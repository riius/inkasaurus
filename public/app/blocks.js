/*
  Inkasaurus store blocks.
  One renderer shared by the public store (store.html) and the drag-and-drop builder (builder.html),
  so the preview is exactly what customers see. Requires app.js (window.Inka) first.
*/
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nl = (s) => esc(s).replace(/\n/g, "<br>");
  const uid = () => "b" + Math.random().toString(36).slice(2, 10);

  /* Only our own images, uploaded files or (in the demo) data URLs are allowed as image sources. */
  const PRESET_IMAGES = [
    ["img/tee-white.webp", "White tee"], ["img/tee-black.webp", "Black tee"], ["img/tee-royal.webp", "Royal tee"],
    ["img/hoodie-white.webp", "Hoodie"], ["img/hoodies.webp", "Hoodie stack"], ["img/longsleeve-white.webp", "Long sleeve"], ["img/tote-white.webp", "Tote"]
  ];
  function safeImg(u) {
    u = String(u || "");
    if (/^\/api\/files\/[a-f0-9-]{36}$/.test(u)) return u;
    if (/^img\/[a-z0-9-]+\.webp$/.test(u)) return u;
    if (/^img\/tex\/[a-z-]+\.svg$/.test(u)) return u;
    if (/^https:\/\/www\.ssactivewear\.com\/Images\/[A-Za-z0-9_\/.-]{3,200}$/.test(u)) return u;
    if (/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(u)) return u;
    return "";
  }
  function safeLink(u) {
    u = String(u || "").trim();
    if (/^#[a-z0-9-]{1,40}$/i.test(u)) return u;
    if (/^https?:\/\/[^\s"'<>]+$/i.test(u)) return u;
    if (/^mailto:[^\s"'<>]+$/i.test(u)) return u;
    return "#shop";
  }
  const btn = (label, link, cls) => label ? `<a class="sf-btn ${cls || ""}" href="${esc(safeLink(link))}"${/^https?:/.test(link || "") ? ' target="_blank" rel="noopener"' : ""}>${esc(label)}</a>` : "";

  function productCard(p, ctx, o) {
    const sp = Inka.spec(p); o = o || {};
    const bits = [o.type !== false ? esc(sp.name) : "", o.price !== false ? Inka.money(p.price_cents) + (ctx.showFrom !== false && o.bulk !== false ? `, as low as ${Inka.money(Inka.unitPrice(p.price_cents, 144))}` : "") : ""].filter(Boolean);
    return `<button class="sf-card" type="button" data-p="${esc(p.id)}">${productPic(p, p.colors[0], ctx)}<b>${esc(p.name)}</b>${bits.length ? `<span>${bits.join(" · ")}</span>` : ""}</button>`;
  }
  function productPic(p, color, ctx) {
    const sp = Inka.spec(p), c = Inka.colorOf(p, color);
    const art = p.art_url ? safeImg(p.art_url) || (ctx && ctx.allowAnyArt ? p.art_url : "") : "";
    const src = c.img && c.img.startsWith("img/") ? (ctx.base || "") + c.img : c.img;
    return `<div class="sf-pic${sp.tote ? " tote" : ""}"><img src="${esc(src)}" alt="${esc(p.name)} in ${esc(c.name)}" loading="lazy">${art ? `<img class="u" src="${esc(art)}" alt="">` : ""}</div>`;
  }
  const imgSrc = (u, ctx) => { const s = safeImg(u); return s && s.startsWith("img/") ? ctx.base + s : s; };

  /* ---------- Block types ---------- */
  const B = {};
  B.announcement = {
    label: "Announcement bar", group: "Basics", icon: "M4 9h16M4 15h10",
    fields: [{ k: "text", t: "text", label: "Message" }, { k: "link", t: "link", label: "Link (optional)" }, { k: "size", t: "select", label: "Text size", options: [["s", "Small"], ["m", "Medium"], ["l", "Large"]] }, { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"]] }],
    defaults: () => ({ text: "Free local pickup on every order", link: "", size: "s", align: "center" }),
    render: (p) => `<div class="sf-ann sz-${["s", "m", "l"].includes(p.size) ? p.size : "s"}${p.align === "left" ? " left" : ""}">${p.link ? `<a href="${esc(safeLink(p.link))}">${esc(p.text)}</a>` : esc(p.text)}</div>`
  };
  B.hero = {
    label: "Banner", group: "Basics", icon: "M3 5h18v14H3zM7 10h7M7 14h4",
    fields: [
      { k: "heading", t: "textarea", label: "Headline", rows: 2 }, { k: "text", t: "textarea", label: "Text" },
      { k: "button", t: "text", label: "Button label" }, { k: "link", t: "link", label: "Button link" },
      { k: "style", t: "select", label: "Style", options: [["plain", "Plain"], ["brand", "Brand color"], ["image", "Photo beside text"]] },
      { k: "image", t: "image", label: "Photo", when: (p) => p.style === "image" },
      { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"]], when: (p) => p.style !== "image" },
      { k: "size", t: "select", label: "Height", options: [["s", "Compact"], ["m", "Medium"], ["l", "Tall"]] }
    ],
    defaults: () => ({ heading: "Wear your crew.", text: "Custom tees for teams, bands and businesses. Order by size and the bulk price applies for you.", button: "Shop now", link: "#shop", style: "plain", image: "img/tee-white.webp", align: "left", size: "m" }),
    render: (p, ctx) => {
      const img = p.style === "image" ? imgSrc(p.image, ctx) : "";
      return `<div class="sf-hero ${esc(p.style || "plain")} sz-${esc(p.size || "m")} ${p.align === "center" && !img ? "center" : ""}"><div class="sf-wrap sf-hero-in"><div class="sf-hero-copy"><h1>${nl(p.heading)}</h1>${p.text ? `<p>${nl(p.text)}</p>` : ""}${btn(p.button, p.link, p.style === "brand" ? "inv" : "")}</div>${img ? `<div class="sf-hero-img"><img src="${esc(img)}" alt=""></div>` : ""}</div></div>`;
    }
  };
  B.products = {
    label: "Product grid", group: "Selling", icon: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "text", t: "textarea", label: "Text under the heading (optional)", rows: 2 }, { k: "cols", t: "select", label: "Columns on desktop", options: [["2", "2"], ["3", "3"], ["4", "4"]] }, { k: "limit", t: "select", label: "Show", options: [["0", "All products"], ["3", "First 3"], ["4", "First 4"], ["6", "First 6"], ["8", "First 8"]] },
      { k: "count", t: "toggle", label: "Show how many items" }, { k: "ptype", t: "toggle", label: "Show the product type" }, { k: "price", t: "toggle", label: "Show the price" }, { k: "bulk", t: "toggle", label: "Show the bulk price", when: (p) => p.price !== false }],
    defaults: () => ({ heading: "Shop", text: "", cols: "3", limit: "0", count: true, ptype: true, price: true, bulk: true }),
    render: (p, ctx) => {
      const n = +p.limit || 0, list = n ? ctx.products.slice(0, n) : ctx.products, o = { type: p.ptype !== false, price: p.price !== false, bulk: p.bulk !== false };
      return `<section class="sf-sec sf-wrap" id="shop"><div class="sf-sh"><div><h2>${esc(p.heading)}</h2>${p.text ? `<p class="sf-shp">${nl(p.text)}</p>` : ""}</div>${p.count !== false ? `<span>${ctx.products.length} ${ctx.products.length === 1 ? "item" : "items"}</span>` : ""}</div>${list.length ? `<div class="sf-grid c${esc(p.cols || "3")}">${list.map((x) => productCard(x, ctx, o)).join("")}</div>` : `<div class="sf-empty">${ctx.editing ? "Your products show up here. Add some under Products in your dashboard." : "New products are on the way. Check back soon."}</div>`}</section>`;
    }
  };
  B.featured = {
    label: "Featured product", group: "Selling", icon: "M4 5h8v14H4zM15 8h5M15 12h5M15 16h3",
    fields: [{ k: "product", t: "product", label: "Product" }, { k: "heading", t: "text", label: "Headline (optional)" }, { k: "text", t: "textarea", label: "Text" }, { k: "button", t: "text", label: "Button label" }, { k: "side", t: "select", label: "Photo side", options: [["left", "Left"], ["right", "Right"]] }, { k: "price", t: "toggle", label: "Show the price" }, { k: "bulk", t: "toggle", label: "Show the bulk price", when: (p) => p.price !== false }],
    defaults: () => ({ product: "", heading: "", text: "Our best seller. Soft, heavyweight cotton with a print that lasts.", button: "Order now", side: "left", price: true, bulk: true }),
    render: (p, ctx) => {
      const prod = ctx.products.find((x) => x.id === p.product) || ctx.products[0];
      if (!prod) return `<section class="sf-sec sf-wrap"><div class="sf-empty">${ctx.editing ? "Pick a product to feature. Add products in your dashboard first." : ""}</div></section>`;
      return `<section class="sf-sec sf-wrap"><div class="sf-split ${p.side === "right" ? "rev" : ""}"><button type="button" class="sf-feat-pic" data-p="${esc(prod.id)}" aria-label="${esc(prod.name)}">${productPic(prod, prod.colors[0], ctx)}</button><div><h2>${esc(p.heading || prod.name)}</h2>${p.price !== false ? `<p class="sf-price">${Inka.money(prod.price_cents)}${p.bulk !== false ? ` <span>as low as ${Inka.money(Inka.unitPrice(prod.price_cents, 144))} in bulk</span>` : ""}</p>` : ""}${p.text ? `<p>${nl(p.text)}</p>` : ""}${p.button ? `<button type="button" class="sf-btn" data-p="${esc(prod.id)}">${esc(p.button)}</button>` : ""}</div></div></section>`;
    }
  };
  B.imagetext = {
    label: "Image with text", group: "Content", icon: "M3 6h8v12H3zM14 8h7M14 12h7M14 16h4",
    fields: [{ k: "image", t: "image", label: "Image" }, { k: "heading", t: "text", label: "Heading" }, { k: "text", t: "textarea", label: "Text" }, { k: "button", t: "text", label: "Button label" }, { k: "link", t: "link", label: "Button link" }, { k: "side", t: "select", label: "Image side", options: [["left", "Left"], ["right", "Right"]] },
      { k: "shape", t: "select", label: "Image shape", options: [["ls", "Landscape"], ["sq", "Square"], ["pt", "Portrait"], ["wide", "Wide"]] }, { k: "fit", t: "select", label: "Image fit", options: [["fill", "Fill the box"], ["fit", "Show all of it"]] }],
    defaults: () => ({ image: "img/hoodies.webp", heading: "Need something custom?", text: "Pick any product, then describe your design in the order notes. You get a proof before anything prints.", button: "Start an order", link: "#shop", side: "left", shape: "ls", fit: "fill" }),
    render: (p, ctx) => { const img = imgSrc(p.image, ctx); return `<section class="sf-sec sf-wrap"><div class="sf-split ${p.side === "right" ? "rev" : ""}"><div class="sf-imgbox sh-${["sq", "pt", "wide"].includes(p.shape) ? p.shape : "ls"}${p.fit === "fit" ? " fit" : ""}">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ""}</div><div><h2>${esc(p.heading)}</h2>${p.text ? `<p>${nl(p.text)}</p>` : ""}${btn(p.button, p.link)}</div></div></section>`; }
  };
  B.text = {
    label: "Text", group: "Content", icon: "M5 6h14M5 10h14M5 14h10M5 18h12",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "text", t: "textarea", label: "Text", rows: 5 }, { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"]] }],
    defaults: () => ({ heading: "About us", text: "We print for teams, schools, bands and small brands. Every order gets a proof before it goes on press.", align: "left" }),
    render: (p) => `<section class="sf-sec sf-wrap sf-text ${p.align === "center" ? "center" : ""}">${p.heading ? `<h2>${esc(p.heading)}</h2>` : ""}${p.text ? `<p>${nl(p.text)}</p>` : ""}</section>`
  };
  B.bulk = {
    label: "Bulk pricing", group: "Selling", icon: "M4 19V9M10 19V5M16 19v-7M22 19H2",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "note", t: "textarea", label: "Note" }],
    defaults: () => ({ heading: "Bulk pricing", note: "Mix sizes in one style and the discount applies to the whole line." }),
    render: (p) => `<section class="sf-sec sf-wrap"><div class="sf-sh"><h2>${esc(p.heading)}</h2></div><div class="sf-tiers">${Inka.TIERS.slice().reverse().map((t) => `<div>${t[0]}+ pieces<b>${t[1] ? Math.round(t[1] * 100) + "% off" : "Base price"}</b></div>`).join("")}</div>${p.note ? `<p class="sf-note">${nl(p.note)}</p>` : ""}</section>`
  };
  B.countdown = {
    label: "Order deadline", group: "Selling", icon: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "date", t: "date", label: "Orders close on" }, { k: "text", t: "textarea", label: "Text" }],
    defaults: () => ({ heading: "Team orders close soon", date: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10), text: "Everything ships together after the deadline." }),
    render: (p) => {
      const end = Date.parse((p.date || "") + "T23:59:59"), left = Math.ceil((end - Date.now()) / 864e5);
      const msg = !isFinite(end) ? "Set a date" : left > 1 ? `${left} days left` : left === 1 ? "Last day to order" : "Orders are closed";
      const nice = isFinite(end) ? new Date(end).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" }) : "";
      return `<section class="sf-sec sf-wrap"><div class="sf-count"><div><h2>${esc(p.heading)}</h2>${p.text ? `<p>${nl(p.text)}</p>` : ""}</div><div class="sf-count-n"><b>${esc(msg)}</b>${nice ? `<span>Closes ${esc(nice)}</span>` : ""}</div></div></section>`;
    }
  };
  B.steps = {
    label: "How it works", group: "Content", icon: "M4 12h4M10 12h4M16 12h4M6 8v8M12 8v8M18 8v8",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Steps", item: [{ k: "title", t: "text", label: "Step" }], add: { title: "New step" } }],
    defaults: () => ({ heading: "How your order moves", items: [{ title: "Order sent" }, { title: "Proof approved" }, { title: "Printing" }, { title: "Shipped" }] }),
    render: (p) => `<section class="sf-sec sf-wrap"><div class="sf-sh"><h2>${esc(p.heading)}</h2></div><ol class="sf-steps">${(p.items || []).filter((x) => x && typeof x === "object").map((x, i) => `<li><i>${i + 1}</i>${esc(x.title)}</li>`).join("")}</ol></section>`
  };
  B.faq = {
    label: "Questions (FAQ)", group: "Content", icon: "M9 9a3 3 0 1 1 4 2.8c-.6.3-1 .9-1 1.6V14M12 18h.01",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Questions", item: [{ k: "q", t: "text", label: "Question" }, { k: "a", t: "textarea", label: "Answer" }], add: { q: "New question", a: "" } }, { k: "first", t: "toggle", label: "Open the first question" }],
    defaults: () => ({ heading: "Questions", items: [{ q: "How long does an order take?", a: "Most orders ship 7 to 10 business days after you approve the proof." }, { q: "Is there a minimum?", a: "No minimum. Bulk discounts start at 12 pieces." }, { q: "Can I mix sizes?", a: "Yes. Sizes in the same style count together toward the bulk price." }] }),
    render: (p) => `<section class="sf-sec sf-wrap sf-faq"><h2>${esc(p.heading)}</h2>${(p.items || []).filter((x) => x && typeof x === "object").map((x, i) => `<details${p.first && i === 0 ? " open" : ""}><summary>${esc(x.q)}</summary><p>${nl(x.a)}</p></details>`).join("")}</section>`
  };
  B.testimonials = {
    label: "Customer quotes", group: "Content", icon: "M7 10h4v6H5v-4a4 4 0 0 1 2-3.5M16 10h4v6h-6v-4a4 4 0 0 1 2-3.5",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Quotes from your customers", item: [{ k: "quote", t: "textarea", label: "What they said" }, { k: "name", t: "text", label: "Name" }, { k: "role", t: "text", label: "Team, school or business (optional)" }, { k: "photo", t: "image", label: "Their photo (optional)" }], add: { quote: "", name: "", role: "", photo: "" } },
      { k: "stars", t: "toggle", label: "Show five stars" }],
    defaults: () => ({ heading: "What customers say", stars: false, items: [{ quote: "Add a real quote from one of your customers here.", name: "Customer name", role: "", photo: "" }] }),
    render: (p, ctx) => `<section class="sf-sec sf-wrap"><div class="sf-sh"><h2>${esc(p.heading)}</h2></div><div class="sf-quotes">${(p.items || []).filter((x) => x && typeof x === "object").map((x) => { const ph = imgSrc(x.photo, ctx); return `<figure>${p.stars ? '<div class="sf-stars" role="img" aria-label="5 out of 5 stars">★★★★★</div>' : ""}<blockquote>${nl(x.quote)}</blockquote>${x.name || ph ? `<figcaption>${ph ? `<img src="${esc(ph)}" alt="" loading="lazy">` : ""}<span>${esc(x.name)}${x.role ? `<small>${esc(x.role)}</small>` : ""}</span></figcaption>` : ""}</figure>`; }).join("")}</div></section>`
  };
  B.contact = {
    label: "Contact", group: "Basics", icon: "M4 6h16v12H4zM4 7l8 6 8-6",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "email", t: "text", label: "Email" }, { k: "phone", t: "text", label: "Phone" }, { k: "address", t: "textarea", label: "Address", rows: 2 }, { k: "hours", t: "textarea", label: "Hours", rows: 2 }],
    defaults: () => ({ heading: "Visit or get in touch", email: "", phone: "", address: "", hours: "Mon to Fri, 9 to 5" }),
    render: (p, ctx) => {
      const rows = [["Email", p.email && /^[^\s@]+@[^\s@]+$/.test(p.email) ? `<a href="mailto:${esc(p.email)}">${esc(p.email)}</a>` : esc(p.email)], ["Phone", p.phone ? `<a href="tel:${esc(String(p.phone).replace(/[^0-9+]/g, ""))}">${esc(p.phone)}</a>` : ""], ["Address", nl(p.address)], ["Hours", nl(p.hours)]].filter((r) => r[1]);
      return `<section class="sf-sec sf-wrap" id="contact"><div class="sf-contact"><h2>${esc(p.heading)}</h2><dl>${rows.length ? rows.map((r) => `<div><dt>${r[0]}</dt><dd>${r[1]}</dd></div>`).join("") : ctx.editing ? `<div><dd>Add your email, phone or address on the right.</dd></div>` : ""}</dl></div></section>`;
    }
  };

  B.marquee = {
    label: "Scrolling text", group: "Content", icon: "M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4",
    noMotion: true,
    fields: [{ k: "text", t: "text", label: "Phrases, separated by |" }, { k: "sep", t: "sep", label: "Between phrases" }, { k: "sepsize", t: "select", label: "Separator size", options: [["s", "Small"], ["m", "Medium"], ["l", "Large"]] },
      { k: "scroll", t: "toggle", label: "Move with scrolling instead of looping" },
      { k: "speed", t: "range", label: "Speed", min: 1, max: 10, step: 1, unit: "", when: (p) => !p.scroll },
      { k: "dir", t: "select", label: "Direction", options: [["left", "Left"], ["right", "Right"]] },
      { k: "size", t: "select", label: "Size", options: [["s", "S"], ["m", "M"], ["l", "L"], ["xl", "XL"]] },
      { k: "style", t: "select", label: "Style", options: [["solid", "Solid"], ["outline", "Outline"], ["band", "Brand band"]] },
      { k: "pause", t: "toggle", label: "Pause when the mouse is over it", when: (p) => !p.scroll }],
    defaults: () => ({ text: "Screen print | Embroidery | DTF | Team orders | Local pickup", sep: "✦", sepsize: "m", speed: 4, dir: "left", size: "l", style: "solid", pause: true, scroll: false }),
    render: (p) => {
      const parts = String(p.text || "").split("|").map((x) => x.trim()).filter(Boolean).slice(0, 12);
      if (!parts.length) parts.push("Your words here");
      const sep = esc(String(p.sep || "").slice(0, 4));
      const ss = ["s", "l"].includes(p.sepsize) ? " " + p.sepsize : "";
      const run = parts.map((x) => `<span>${esc(x)}</span>${sep ? `<i class="sep${ss}" aria-hidden="true">${sep}</i>` : ""}`).join("");
      const group = () => `<div class="sf-mq-g" aria-hidden="true">${run}${run}${run}</div>`;
      const dur = (60 / Math.min(10, Math.max(1, +p.speed || 4))).toFixed(1);
      const size = ["s", "m", "l", "xl"].includes(p.size) ? p.size : "l", st = ["solid", "outline", "band"].includes(p.style) ? p.style : "solid";
      return `<section class="sf-mq sz-${size} st-${st}${p.pause && !p.scroll ? " ph" : ""}"><span class="sf-sr">${esc(parts.join(", "))}</span><div class="sf-mq-t ${p.dir === "right" ? "right" : "left"}${p.scroll ? " byscroll" : ""}"${p.scroll ? ` data-mqscroll="${p.dir === "right" ? "right" : "left"}"` : ""} style="--mq-dur:${dur}s">${group()}${group()}</div></section>`;
    }
  };
  const SEPS = ["✦", "•", "●", "○", "◆", "◇", "★", "☆", "✶", "✺", "❋", "✿", "✕", "+", "/", "|", "—", "→", "※", "♥", "☻", "⚡"];
  B.spacer = {
    label: "Space", group: "Basics", icon: "M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4",
    fields: [{ k: "size", t: "select", label: "Height", options: [["s", "Small"], ["m", "Medium"], ["l", "Large"], ["c", "Custom"]] },
      { k: "h", t: "range", label: "Custom height", min: 8, max: 800, step: 4, unit: "px", when: (p) => p.size === "c" },
      { k: "line", t: "toggle", label: "Show a divider line" }],
    defaults: () => ({ size: "m", h: 240, line: false }),
    render: (p) => { const h = Math.min(800, Math.max(8, parseInt(p.h, 10) || 240)); return `<div class="sf-space ${esc(p.size || "m")}"${p.size === "c" ? ` style="height:${h}px"` : ""}>${p.line ? '<hr class="sf-wrap">' : ""}</div>`; }
  };


  /* ---------- More blocks ---------- */
  function videoEmbed(u) {
    u = String(u || "").trim(); let m;
    if ((m = u.match(/(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/))) return "https://www.youtube-nocookie.com/embed/" + m[1] + "?rel=0";
    if ((m = u.match(/vimeo\.com\/(?:video\/)?(\d{5,12})/))) return "https://player.vimeo.com/video/" + m[1] + "?dnt=1";
    return "";
  }
  B.video = {
    label: "Video", group: "Media", icon: "M4 6h16v12H4zM10 9.5v5l4.5-2.5z",
    fields: [{ k: "url", t: "text", label: "YouTube or Vimeo link" }, { k: "heading", t: "text", label: "Heading (optional)" }, { k: "caption", t: "textarea", label: "Caption (optional)", rows: 2 }, { k: "width", t: "select", label: "Width", options: [["wide", "Wide"], ["narrow", "Narrow"]] }],
    defaults: () => ({ url: "", heading: "See how we print", caption: "", width: "wide" }),
    render: (p, ctx) => {
      const src = videoEmbed(p.url);
      return `<section class="sf-sec sf-wrap ${p.width === "narrow" ? "sf-narrow" : ""}">${p.heading ? `<div class="sf-sh"><h2>${esc(p.heading)}</h2></div>` : ""}<div class="sf-video">${src ? `<iframe src="${esc(src)}" title="${esc(p.heading || "Video")}" loading="lazy" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>` : `<div class="sf-video-empty">${ctx.editing ? "Paste a YouTube or Vimeo link on the right." : ""}</div>`}</div>${p.caption ? `<p class="sf-note">${nl(p.caption)}</p>` : ""}</section>`;
    }
  };
  B.gallery = {
    label: "Photo gallery", group: "Media", icon: "M3 5h8v6H3zM13 5h8v6h-8zM3 13h8v6H3zM13 13h8v6h-8z",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "cols", t: "select", label: "Columns", options: [["2", "2"], ["3", "3"], ["4", "4"]] }, { k: "items", t: "list", label: "Photos", item: [{ k: "image", t: "image", label: "Photo" }, { k: "caption", t: "text", label: "Caption (optional)" }], add: { image: "img/tee-black.webp", caption: "" } }],
    defaults: () => ({ heading: "Recent work", cols: "3", items: [{ image: "img/tee-white.webp", caption: "" }, { image: "img/hoodies.webp", caption: "" }, { image: "img/tee-royal.webp", caption: "" }] }),
    render: (p, ctx) => `<section class="sf-sec sf-wrap">${p.heading ? `<div class="sf-sh"><h2>${esc(p.heading)}</h2></div>` : ""}<div class="sf-gallery c${esc(p.cols || "3")}">${(p.items || []).filter((x) => x && typeof x === "object").map((x) => { const s = imgSrc(x.image, ctx); return s ? `<figure><img src="${esc(s)}" alt="${esc(x.caption || "")}" loading="lazy">${x.caption ? `<figcaption>${esc(x.caption)}</figcaption>` : ""}</figure>` : ""; }).join("")}</div></section>`
  };
  const SOCIAL = [["instagram", "Instagram"], ["tiktok", "TikTok"], ["facebook", "Facebook"], ["x", "X"], ["youtube", "YouTube"], ["pinterest", "Pinterest"], ["threads", "Threads"]];
  const NETS = () => window.InkaSocial || [];
  function netOf(x) {
    const url = String(x.url || "");
    if (x.net && x.net !== "auto" && x.net !== "other") return NETS().find((n) => n[0] === x.net);
    if (x.net === "other") return null;
    return NETS().find((n) => new RegExp(n[2], "i").test(url.replace(/^https?:\/\/(www\.)?/i, "")) && (n[0] !== "email" || /^mailto:/i.test(url)));
  }
  const socialIcon = (n) => n ? `<svg viewBox="0 0 24 24" aria-hidden="true"${n[0] === "email" || n[0] === "website" ? ' fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"' : ' fill="currentColor"'}><path d="${esc(n[3])}"/></svg>` : "";
  function socialLinks(p) {
    if (Array.isArray(p.links)) return p.links.filter((x) => x && typeof x === "object");
    return SOCIAL.map(([k]) => ({ net: k, url: p[k] || "" }));
  }
  B.social = {
    label: "Social links", group: "Basics", icon: "M8 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0M3 12h2M19 12h2M12 3v2M12 19v2",
    fields: [{ k: "heading", t: "text", label: "Heading" },
      { k: "links", t: "list", label: "Your links", item: [{ k: "url", t: "text", label: "Profile link, like https://instagram.com/yourshop" }, { k: "net", t: "net", label: "Icon" }, { k: "img", t: "image", label: "Your own icon", when: (x) => x.net === "other" }, { k: "name", t: "text", label: "Name shown (optional)" }], add: { url: "", net: "auto", img: "", name: "" } },
      { k: "show", t: "select", label: "Show", options: [["both", "Icons and names"], ["icons", "Icons only"], ["names", "Names only"]] },
      { k: "shape", t: "select", label: "Shape", options: [["pill", "Pill"], ["square", "Rounded"], ["circle", "Circle"], ["plain", "No box"]] },
      { k: "isize", t: "range", label: "Icon size", min: 14, max: 44, step: 2, unit: "px", when: (p) => p.show !== "names" },
      { k: "brand", t: "toggle", label: "Use each platform’s own color", when: (p) => p.show !== "names" },
      { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"]] }],
    defaults: () => ({ heading: "Follow along", links: [{ url: "", net: "instagram", img: "", name: "" }, { url: "", net: "tiktok", img: "", name: "" }, { url: "", net: "facebook", img: "", name: "" }], show: "both", shape: "pill", isize: 18, brand: false, align: "center" }),
    render: (p, ctx) => {
      const links = socialLinks(p).filter((x) => /^(https:\/\/|mailto:)[^\s"'<>]+$/i.test(x.url || ""));
      if (!links.length && !ctx.editing) return "";
      const show = ["icons", "names"].includes(p.show) ? p.show : "both", shape = ["square", "circle", "plain"].includes(p.shape) ? p.shape : "pill";
      const COLORS = { instagram: "#E4405F", tiktok: "#000000", facebook: "#0866FF", x: "#000000", youtube: "#FF0000", pinterest: "#BD081C", threads: "#000000", linkedin: "#0A66C2", snapchat: "#FFFC00", whatsapp: "#25D366", discord: "#5865F2", twitch: "#9146FF", kick: "#53FC18", spotify: "#1ED760", applemusic: "#FA243C", soundcloud: "#FF5500", bandcamp: "#408294", etsy: "#F16521", reddit: "#FF4500", telegram: "#26A5E4", bluesky: "#0285FF", mastodon: "#6364FF", tumblr: "#36465D", patreon: "#000000", behance: "#1769FF", dribbble: "#EA4C89", vimeo: "#1AB7EA", linktree: "#43E55E" };
      const item = (x) => {
        const n = netOf(x), own = imgSrc(x.img, ctx), name = x.name || (n ? n[1] : "Link"), ico = own ? `<img src="${esc(own)}" alt="">` : socialIcon(n || NETS().find((q) => q[0] === "website"));
        const col = p.brand && n && COLORS[n[0]] ? ` style="--nc:${COLORS[n[0]]}"` : "";
        return `<a href="${esc(x.url)}"${/^https:/i.test(x.url) ? ' target="_blank" rel="noopener"' : ""}${show === "icons" ? ` aria-label="${esc(name)}"` : ""}${col}>${show !== "names" ? ico : ""}${show !== "icons" ? `<span>${esc(name)}</span>` : ""}</a>`;
      };
      return `<section class="sf-sec sf-wrap sf-social ${p.align === "center" ? "center" : ""}">${p.heading ? `<h2>${esc(p.heading)}</h2>` : ""}<div class="sf-social-l sh-${shape} sw-${show}${p.brand ? " brandc" : ""}" style="--is:${clampN(p.isize, 14, 44, 18)}px">${links.length ? links.map(item).join("") : ctx.editing ? `<span class="sf-note">Paste your profile links on the right. Only the ones you fill in show up.</span>` : ""}</div></section>`;
    }
  };
  B.newsletter = {
    label: "Newsletter sign-up", group: "Selling", icon: "M4 6h16v12H4zM4 7l8 6 8-6M17 16l2 2 3-3",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "text", t: "textarea", label: "Text", rows: 2 }, { k: "button", t: "text", label: "Button label" }, { k: "thanks", t: "text", label: "Message after signing up" }, { k: "style", t: "select", label: "Style", options: [["card", "Card"], ["brand", "Brand color"]] }],
    defaults: () => ({ heading: "Get first dibs on new drops", text: "New designs, restocks and team store deadlines. No spam.", button: "Sign up", thanks: "You’re on the list. Thanks!", style: "card" }),
    render: (p) => `<section class="sf-sec sf-wrap"><div class="sf-news ${p.style === "brand" ? "brand" : ""}"><div><h2>${esc(p.heading)}</h2>${p.text ? `<p>${nl(p.text)}</p>` : ""}</div><form class="sf-news-f" data-news data-thanks="${esc(p.thanks)}" novalidate><label class="sf-sr" for="nw-${esc(p.heading.length)}">Email address</label><input type="email" name="email" placeholder="you@example.com" autocomplete="email" required><button class="sf-btn ${p.style === "brand" ? "inv" : ""}" type="submit">${esc(p.button || "Sign up")}</button><p class="sf-news-msg" role="status"></p></form></div></section>`
  };
  B.sizechart = {
    label: "Size chart", group: "Selling", icon: "M3 7h18v10H3zM7 7v4M11 7v6M15 7v4M19 7v6",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "sizes", t: "text", label: "Sizes, separated by commas" }, { k: "rows", t: "list", label: "Measurements", item: [{ k: "label", t: "text", label: "Measurement" }, { k: "values", t: "text", label: "Values, in the same order as the sizes" }], add: { label: "Sleeve length (in)", values: "" } }, { k: "note", t: "textarea", label: "Note", rows: 2 }],
    defaults: () => ({ heading: "Size chart", sizes: "S, M, L, XL, 2XL", rows: [{ label: "Body width (in)", values: "18, 20, 22, 24, 26" }, { label: "Body length (in)", values: "28, 29, 30, 31, 32" }], note: "Measured flat. Between sizes? Size up for a relaxed fit." }),
    render: (p) => {
      const sizes = String(p.sizes || "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12);
      const rows = (p.rows || []).filter((x) => x && typeof x === "object");
      return `<section class="sf-sec sf-wrap"><div class="sf-sh"><h2>${esc(p.heading)}</h2></div><div class="sf-table-w"><table class="sf-table"><thead><tr><th scope="col"><span class="sf-sr">Measurement</span></th>${sizes.map((z) => `<th scope="col">${esc(z)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => { const v = String(r.values || "").split(",").map((x) => x.trim()); return `<tr><th scope="row">${esc(r.label)}</th>${sizes.map((_, i) => `<td>${esc(v[i] || "")}</td>`).join("")}</tr>`; }).join("")}</tbody></table></div>${p.note ? `<p class="sf-note">${nl(p.note)}</p>` : ""}</section>`;
    }
  };
  B.logos = {
    label: "Logo strip", group: "Content", icon: "M3 9h5v6H3zM10 9h4v6h-4zM16 9h5v6h-5z",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Logos or names", item: [{ k: "image", t: "image", label: "Logo (optional)" }, { k: "name", t: "text", label: "Name" }], add: { image: "", name: "New partner" } },
      { k: "color", t: "toggle", label: "Show logos in full color" }, { k: "h", t: "range", label: "Logo height", min: 24, max: 120, step: 4, unit: "px" }],
    defaults: () => ({ heading: "Trusted by teams and schools", color: false, h: 44, items: [{ image: "", name: "Northside FC" }, { image: "", name: "Lincoln High" }, { image: "", name: "Riverbend Run Club" }, { image: "", name: "Cedar Brewing" }] }),
    render: (p, ctx) => `<section class="sf-sec sf-wrap sf-logos${p.color ? " color" : ""}" style="--lg-h:${clampN(p.h, 24, 120, 44)}px">${p.heading ? `<p class="sf-logos-h">${esc(p.heading)}</p>` : ""}<ul>${(p.items || []).filter((x) => x && typeof x === "object").map((x) => { const s = imgSrc(x.image, ctx); return `<li>${s ? `<img src="${esc(s)}" alt="${esc(x.name || "")}" loading="lazy">` : `<span>${esc(x.name)}</span>`}</li>`; }).join("")}</ul></section>`
  };
  B.map = {
    label: "Map", group: "Basics", icon: "M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "address", t: "textarea", label: "Address", rows: 2 }, { k: "text", t: "textarea", label: "Directions or pickup notes", rows: 2 }],
    defaults: () => ({ heading: "Pick up at the shop", address: "", text: "Local pickup is free. We’ll email you when your order is ready." }),
    render: (p, ctx) => {
      const a = String(p.address || "").trim();
      return `<section class="sf-sec sf-wrap"><div class="sf-map"><div><h2>${esc(p.heading)}</h2>${a ? `<p class="sf-map-a">${nl(a)}</p>` : ""}${p.text ? `<p>${nl(p.text)}</p>` : ""}${a ? `<a class="sf-btn" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(a)}" target="_blank" rel="noopener">Get directions</a>` : ""}</div><div class="sf-map-f">${a ? `<iframe title="Map of ${esc(a)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${encodeURIComponent(a)}&output=embed"></iframe>` : `<div class="sf-video-empty">${ctx.editing ? "Type an address on the right." : ""}</div>`}</div></div></section>`;
    }
  };
  const FICONS = { shirt: "M8 3 4 6l2 4 2-1v12h8V9l2 1 2-4-4-3c0 2-2 3-4 3S8 5 8 3z", truck: "M3 6h11v9H3zM14 9h4l3 3v3h-7zM7 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM17 18a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z", clock: "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z", star: "m12 3 2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z", check: "M5 12.5 10 17 19 7", palette: "M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.2-1-1.4-1-2.4 0-.9.7-1.5 1.6-1.5H16a5 5 0 0 0 5-5c0-4.1-4-7.5-9-7.5zM7.5 11a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM10.5 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2zM15 7.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z", heart: "M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z", leaf: "M5 19c0-8 5-14 15-14 0 10-6 15-14 15M5 19l7-7", bolt: "M13 2 4 14h7l-1 8 9-12h-7z", gift: "M4 11h16v10H4zM3 7h18v4H3zM12 7v14M12 7S10 3 7.5 3a2 2 0 0 0 0 4M12 7s2-4 4.5-4a2 2 0 0 1 0 4", shield: "M12 3 5 6v6c0 4.4 3 7.8 7 9 4-1.2 7-4.6 7-9V6z", pin: "M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z", users: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 3.5a4 4 0 0 1 0 7.5M22 21a7 7 0 0 0-4-6.3", box: "M3 7l9-4 9 4v10l-9 4-9-4zM3 7l9 4 9-4M12 11v10", phone: "M5 3h4l2 5-2.5 1.5a11 11 0 0 0 6 6L16 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 5a2 2 0 0 1 2-2z", scissors: "M6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8.1 7.9 20 20M8.1 16.1 20 4" };
  B.features = {
    label: "Feature columns", group: "Content", icon: "M3 5h5v14H3zM10 5h4v14h-4zM16 5h5v14h-5z",
    fields: [{ k: "heading", t: "text", label: "Heading (optional)" }, { k: "items", t: "list", label: "Columns", item: [{ k: "icon", t: "select", label: "Icon", options: Object.keys(FICONS).map((k) => [k, k[0].toUpperCase() + k.slice(1)]) }, { k: "img", t: "image", label: "Or your own icon" }, { k: "title", t: "text", label: "Title" }, { k: "text", t: "textarea", label: "Text" }], add: { icon: "star", img: "", title: "New point", text: "" } },
      { k: "ishape", t: "select", label: "Icon box", options: [["sq", "Rounded"], ["circle", "Circle"], ["none", "No box"]] }, { k: "cards", t: "toggle", label: "Put each column in a box" }, { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"]] }],
    defaults: () => ({ heading: "", items: [{ icon: "shirt", title: "Premium blanks", text: "Soft, heavyweight cotton that holds its shape." }, { icon: "clock", title: "Fast turnaround", text: "Most orders ship 7 to 10 days after proof approval." }, { icon: "check", title: "Proof first", text: "Nothing prints until you approve the mockup." }] }),
    render: (p, ctx) => `<section class="sf-sec sf-wrap">${p.heading ? `<div class="sf-sh"><h2>${esc(p.heading)}</h2></div>` : ""}<div class="sf-feats is-${["circle", "none"].includes(p.ishape) ? p.ishape : "sq"}${p.cards ? " cards" : ""}${p.align === "center" ? " center" : ""}">${(p.items || []).filter((x) => x && typeof x === "object").map((x) => `<div><i>${imgSrc(x.img, ctx) ? `<img src="${esc(imgSrc(x.img, ctx))}" alt="" loading="lazy">` : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${FICONS[x.icon] || FICONS.star}"/></svg>`}</i><h3>${esc(x.title)}</h3>${x.text ? `<p>${nl(x.text)}</p>` : ""}</div>`).join("")}</div></section>`
  };
  B.button = {
    label: "Button", group: "Basics", icon: "M4 8h16v8H4zM8 12h8",
    fields: [{ k: "label", t: "text", label: "Button label" }, { k: "link", t: "link", label: "Link" }, { k: "style", t: "select", label: "Style", options: [["solid", "Solid"], ["outline", "Outline"]] }, { k: "align", t: "select", label: "Alignment", options: [["left", "Left"], ["center", "Center"], ["right", "Right"]] }, { k: "size", t: "select", label: "Size", options: [["s", "Small"], ["m", "Medium"], ["l", "Large"]] }, { k: "full", t: "toggle", label: "Stretch to full width" }],
    defaults: () => ({ label: "Shop all products", link: "#shop", style: "solid", align: "center", size: "m", full: false }),
    render: (p) => `<div class="sf-wrap sf-btnrow ${["center", "right"].includes(p.align) ? p.align : ""}">${btn(p.label, p.link, (p.style === "outline" ? "out" : "") + (["s", "l"].includes(p.size) ? " bs-" + p.size : "") + (p.full ? " full" : ""))}</div>`
  };


  /* Custom code runs in a sandboxed frame with its own blank origin: it can do anything inside its box,
     but it can't read the store, the cart, cookies or the signed-in account. */
  const codeH = new Map();
  const hashStr = (t) => { let h = 5381; for (let i = 0; i < t.length; i++) h = (h * 33 + t.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };
  if (typeof window !== "undefined" && !window.__inkaCodeMsg) {
    window.__inkaCodeMsg = true;
    window.addEventListener("message", (e) => {
      const d = e.data; if (!d || d.inkaCode !== 1 || typeof d.h !== "number") return;
      document.querySelectorAll("iframe.sf-code").forEach((f) => { if (f.contentWindow === e.source && f.dataset.auto === "1") { const h = Math.max(20, Math.min(6000, Math.ceil(d.h))); f.style.height = h + "px"; codeH.set(f.dataset.k, h); } });
    });
  }
  B.code = {
    label: "Custom code", group: "Content", icon: "M8 8l-4 4 4 4M16 8l4 4-4 4M13.5 5l-3 14",
    fields: [{ k: "title", t: "text", label: "Name (for screen readers)" }, { k: "html", t: "code", label: "HTML", rows: 8 }, { k: "css", t: "code", label: "CSS", rows: 6 }, { k: "js", t: "code", label: "JavaScript", rows: 6 },
      { k: "width", t: "select", label: "Width", options: [["wrap", "Page width"], ["full", "Edge to edge"]] },
      { k: "auto", t: "toggle", label: "Grow to fit the content" }, { k: "h", t: "range", label: "Height", min: 40, max: 1600, step: 10, unit: "px", when: (p) => !p.auto }],
    defaults: () => ({ title: "Custom section", html: '<div class="hello">\n  <h2>Your own section</h2>\n  <p>Write any HTML, CSS and JavaScript here.</p>\n  <button id="b">Click me</button>\n</div>', css: ".hello { padding: 40px 20px; text-align: center; font-family: system-ui, sans-serif; }\n.hello button { padding: 12px 20px; border-radius: 999px; border: 0; background: #111; color: #fff; font-size: 15px; cursor: pointer; }", js: "document.getElementById('b').onclick = (e) => { e.target.textContent = 'Thanks!'; };", width: "wrap", auto: true, h: 320 }),
    render: (p) => {
      const safe = (t, tag) => String(t || "").replace(new RegExp("</" + tag, "gi"), "<\\/" + tag);
      const doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>html,body{margin:0;background:transparent}</style><style>${safe(p.css, "style")}</style></head><body>${String(p.html || "")}<script>${safe(p.js, "script")}<\/script><script>(function(){var s=function(){parent.postMessage({inkaCode:1,h:Math.ceil(document.documentElement.getBoundingClientRect().height)},"*")};addEventListener("load",s);if(window.ResizeObserver)new ResizeObserver(s).observe(document.documentElement);s()})()<\/script></body></html>`;
      const k = hashStr(doc), auto = p.auto !== false, h = auto ? codeH.get(k) || 160 : clampN(p.h, 40, 1600, 320);
      return `<section class="sf-codew${p.width === "full" ? "" : " sf-wrap"}"><iframe class="sf-code" title="${esc(p.title || "Custom section")}" sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals" referrerpolicy="no-referrer" data-auto="${auto ? 1 : 0}" data-k="${k}" style="height:${h}px" srcdoc="${esc(doc)}"></iframe></section>`;
    }
  };

  /* Google Fonts. [family, group, heading weight] — fonts that only come in one weight use 400. */
  const FONTS = [
    ["Archivo", "Sans", 800], ["Inter", "Sans", 800], ["Poppins", "Sans", 700], ["Montserrat", "Sans", 800], ["Roboto", "Sans", 700], ["Open Sans", "Sans", 700],
    ["Lato", "Sans", 700], ["Work Sans", "Sans", 700], ["DM Sans", "Sans", 700], ["Manrope", "Sans", 800], ["Space Grotesk", "Sans", 700], ["Outfit", "Sans", 700],
    ["Plus Jakarta Sans", "Sans", 800], ["Rubik", "Sans", 700], ["Nunito", "Sans", 800], ["Figtree", "Sans", 800], ["Sora", "Sans", 700], ["Urbanist", "Sans", 800],
    ["Lexend", "Sans", 700], ["Raleway", "Sans", 800], ["Kanit", "Sans", 700], ["Barlow", "Sans", 700], ["Syne", "Sans", 800], ["Bricolage Grotesque", "Sans", 800],
    ["Barlow Condensed", "Condensed", 700], ["Oswald", "Condensed", 700], ["Bebas Neue", "Condensed", 400], ["Anton", "Condensed", 400], ["League Spartan", "Condensed", 800], ["Archivo Black", "Condensed", 400],
    ["Playfair Display", "Serif", 800], ["Merriweather", "Serif", 700], ["Lora", "Serif", 700], ["DM Serif Display", "Serif", 400], ["Fraunces", "Serif", 800], ["Libre Baskerville", "Serif", 700],
    ["Cormorant Garamond", "Serif", 700], ["EB Garamond", "Serif", 700], ["Bitter", "Serif", 800], ["Crimson Pro", "Serif", 700], ["Abril Fatface", "Serif", 400], ["Alfa Slab One", "Serif", 400],
    ["Unbounded", "Display", 800], ["Bungee", "Display", 400], ["Bangers", "Display", 400], ["Righteous", "Display", 400], ["Russo One", "Display", 400], ["Black Ops One", "Display", 400],
    ["Graduate", "Display", 400], ["Shrikhand", "Display", 400], ["Monoton", "Display", 400], ["Permanent Marker", "Display", 400],
    ["Pacifico", "Script", 400], ["Lobster", "Script", 400], ["Caveat", "Script", 700], ["Dancing Script", "Script", 700], ["Satisfy", "Script", 400], ["Kaushan Script", "Script", 400],
    ["Space Mono", "Mono", 700], ["JetBrains Mono", "Mono", 800], ["IBM Plex Mono", "Mono", 700], ["Courier Prime", "Mono", 700]
  ];
  const FONT_GROUPS = ["Sans", "Condensed", "Serif", "Display", "Script", "Mono"];
  const PAIRINGS = [["Modern", "Archivo", "Archivo"], ["Classic", "Playfair Display", "Lora"], ["Street", "Bebas Neue", "Inter"], ["Bold", "Anton", "Work Sans"], ["Friendly", "Poppins", "Nunito"], ["Varsity", "Graduate", "Barlow"], ["Handmade", "Permanent Marker", "Outfit"], ["Typewriter", "Space Mono", "IBM Plex Mono"]];
  const LEGACY = { modern: ["Archivo", "Archivo"], classic: ["Playfair Display", "Lora"], bold: ["Archivo", "Archivo"], mono: ["Space Mono", "IBM Plex Mono"] };
  const okFont = (f) => typeof f === "string" && /^[A-Za-z0-9 ]{2,40}$/.test(f.trim()) ? f.trim() : "";
  const fontInfo = (f) => FONTS.find((x) => x[0].toLowerCase() === String(f).toLowerCase());
  const fallback = (f) => { const g = (fontInfo(f) || [, "Sans"])[1]; return g === "Serif" ? "Georgia, serif" : g === "Mono" ? "ui-monospace, monospace" : g === "Script" ? "cursive" : "system-ui, sans-serif"; };
  function themeFonts(t) {
    t = t || {}; const leg = LEGACY[t.font] || LEGACY.modern;
    const head = okFont(t.head) || leg[0], body = okFont(t.body) || leg[1];
    const hw = t.font === "bold" && !t.head ? 900 : (fontInfo(head) || [, , 700])[2];
    return { head, body, hw };
  }
  function fontHref(families, text) {
    const fams = [...new Set(families.map(okFont).filter(Boolean))];
    if (!fams.length) return "";
    return "https://fonts.googleapis.com/css2?" + fams.map((f) => "family=" + encodeURIComponent(f).replace(/%20/g, "+")).join("&") + (text ? "&text=" + encodeURIComponent(text) : "") + "&display=swap";
  }
  /* Adds the stylesheets for a theme's fonts to the page. A bold weight is asked for separately, so a font with one weight still loads. */
  function loadFonts(t, doc) {
    doc = doc || document; const f = themeFonts(t);
    [fontHref([f.head, f.body]), ...[f.head, f.body].map((x) => fontHref([x]).replace("family=" + encodeURIComponent(x).replace(/%20/g, "+"), "family=" + encodeURIComponent(x).replace(/%20/g, "+") + ":wght@700"))].forEach((href) => {
      if (!href || doc.querySelector(`link[data-font="${href}"]`)) return;
      const l = doc.createElement("link"); l.rel = "stylesheet"; l.href = href; l.dataset.font = href; doc.head.appendChild(l);
    });
  }

  const ORDER = ["hero", "products", "featured", "bulk", "countdown", "newsletter", "sizechart", "imagetext", "text", "features", "steps", "faq", "testimonials", "logos", "code", "video", "gallery", "contact", "map", "social", "button", "marquee", "announcement", "spacer"];
  const THEMES = { fonts: [["modern", "Modern"], ["classic", "Classic"], ["bold", "Bold"], ["mono", "Typewriter"]], corners: [["soft", "Soft"], ["round", "Round"], ["sharp", "Sharp"]] };

  /* Turns the older five-step setup into blocks, so every existing store has a layout. */
  function defaultLayout(shop) {
    const s = shop.sections || ["hero", "shop", "designer", "bulk"], blocks = [];
    const add = (type, props) => blocks.push({ id: uid(), type, hidden: false, props: { ...B[type].defaults(), ...(props || {}) } });
    if (shop.look === "team") add("announcement", { text: "Team store · order by the deadline your coach shared" });
    if (s.includes("hero")) add("hero", shop.look === "clean" ? { heading: "Shirts printed\nright here in town.", text: "Screen print, embroidery and DTF for teams, schools and small brands.", align: "center" } : shop.look === "team" ? { heading: "Season gear, ready to order.", button: "Order my kit" } : {});
    add("products", { heading: s.includes("hero") ? "Shop" : "Products" });
    if (s.includes("designer")) add("imagetext");
    if (s.includes("bulk")) add("bulk");
    if (s.includes("track")) add("steps");
    if (s.includes("about")) add("text", { heading: "About " + shop.name });
    return { v: 1, theme: { color: shop.brand_color || "#e0216f", dark: shop.look === "bold", font: shop.look === "bold" ? "bold" : "modern", corners: "soft" }, blocks };
  }


  /* ---------- backgrounds: textures and photos behind a block or the whole page ---------- */
  const TEXTURES = [["img/tex/paper.svg", "Paper"], ["img/tex/canvas.svg", "Canvas"], ["img/tex/dots.svg", "Halftone"], ["img/tex/grid.svg", "Grid"], ["img/tex/lines.svg", "Lines"], ["img/tex/speckle.svg", "Speckle"]];
  const isTex = (u) => /^img\/tex\/[a-z-]+\.svg$/.test(String(u || ""));
  const BG_MODES = [["fill", "Fill"], ["fit", "Fit"], ["crop", "Crop"], ["tile", "Tile"]];
  function bgMode(bg) { return BG_MODES.some((m) => m[0] === bg.mode) ? bg.mode : isTex(bg.src) ? "tile" : "fill"; }
  function bgVars(bg, pre) {
    if (!bg || typeof bg !== "object") return "";
    const src = safeImg(bg.src); if (!src) return "";
    const n = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) && v !== null && bg !== null ? Math.min(hi, Math.max(lo, v)) : d; };
    const has = (k) => bg[k] !== undefined && bg[k] !== "" && bg[k] !== null;
    const mode = bgMode(bg);
    /* A url() inside a CSS variable resolves against the stylesheet's folder, so give it the full address. */
    const url = typeof document !== "undefined" && !/^data:/.test(src) ? new URL(src, document.baseURI).href : src;
    const size = mode === "fill" ? "cover" : mode === "fit" ? "contain" : mode === "crop" ? n(bg.zoom, 100, 400, 150) + "% auto" : n(bg.size, 16, 800, isTex(src) ? 200 : 320) + "px auto";
    const x = has("x") ? n(bg.x, 0, 100, 50) : 50, y = has("y") ? n(bg.y, 0, 100, 50) : 50;
    return `--${pre}i:url('${url.replace(/'/g, "%27")}');--${pre}s:${size};--${pre}p:${x}% ${y}%;--${pre}r:${mode === "tile" ? "repeat" : "no-repeat"};--${pre}o:${(has("op") ? n(bg.op, 5, 100, 100) : 100) / 100};--${pre}d:${(has("dim") ? n(bg.dim, 0, 80, 0) : 0) / 100};`;
  }
  function wrapBg(bg, inner) {
    const v = bgVars(bg, "bg"); if (!v) return inner;
    const tone = bg.tone === "light" ? " lt" : bg.tone === "dark" ? " dk" : "";
    const px = has(bg, "px") ? clampN(bg.px, -60, 60, 0) : 0;
    return `<div class="sf-bgw${isTex(bg.src) ? " tex" : ""}${tone}"${px ? ` data-px="${px}"` : ""} style="${v}${px ? `--pxa:${Math.abs(px)}%;` : ""}">${inner}</div>`;
  }

  /* ---------- motion: entrance effects, parallax and scrolling text ---------- */
  const MOTION_FX = [["", "None"], ["fadeup", "Fade up"], ["fade", "Fade in"], ["left", "Slide from left"], ["right", "Slide from right"], ["zoom", "Zoom in"], ["blur", "Blur in"], ["reveal", "Wipe reveal"], ["words", "Words rise"], ["letters", "Letters cascade"], ["cascade", "Items one by one"]];
  const EASES = { smooth: ["Smooth", "cubic-bezier(.22,1,.36,1)"], snappy: ["Snappy", "cubic-bezier(.16,1,.3,1)"], gentle: ["Gentle", "cubic-bezier(.45,0,.55,1)"], easein: ["Ease in", "cubic-bezier(.55,0,1,.45)"], bouncy: ["Bouncy", "cubic-bezier(.34,1.56,.64,1)"], linear: ["Linear", "linear"] };
  const clampN = (v, lo, hi, d) => { v = Number(v); return v === v && v !== Infinity && v !== -Infinity && !(typeof v === "undefined") && v !== null ? Math.min(hi, Math.max(lo, v)) : d; };
  const has = (o, k) => o && o[k] !== undefined && o[k] !== null && o[k] !== "";
  function wrapMotion(m, inner) {
    if (!m || typeof m !== "object") return inner;
    const fx = MOTION_FX.some((x) => x[0] && x[0] === m.fx) ? m.fx : "";
    const drift = has(m, "drift") ? clampN(m.drift, -60, 60, 0) : 0;
    if (!fx && !drift) return inner;
    const dist = has(m, "dist") ? clampN(m.dist, 0, 200, 40) : 40;
    const style = `--m-dur:${has(m, "dur") ? clampN(m.dur, 0.1, 3, 0.9) : 0.9}s;--m-dist:${dist}px;--m-scale:${(1 - dist / 500).toFixed(3)};--m-delay:${has(m, "delay") ? clampN(m.delay, 0, 2, 0) : 0}s;--m-stag:${has(m, "stag") ? clampN(m.stag, 0, 400, 60) : 60}ms;--m-ease:${(EASES[m.ease] || EASES.smooth)[1]}`;
    return `<div class="sf-m"${fx ? ` data-fx="${fx}"` : ""}${m.again ? " data-again" : ""}${drift ? ` data-drift="${drift}"` : ""} style="${style}">${inner}</div>`;
  }
  const Motion = (() => {
    let io = null, live = [], bound = false, ticking = false;
    const reduced = () => !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
    function split(el, mode) {
      if (el.dataset.split) return; el.dataset.split = "1";
      const copy = el.cloneNode(true); copy.querySelectorAll("br").forEach((x) => x.replaceWith(" "));
      el.setAttribute("aria-label", copy.textContent.replace(/\s+/g, " ").trim());
      let i = 0;
      const walk = (node) => {
        [...node.childNodes].forEach((c) => {
          if (c.nodeType === 3) {
            const frag = document.createDocumentFragment();
            c.textContent.split(/(\s+)/).forEach((w) => {
              if (!w) return;
              if (/^\s+$/.test(w)) { frag.appendChild(document.createTextNode(w)); return; }
              const ws = document.createElement("span"); ws.className = "sf-w"; ws.setAttribute("aria-hidden", "true");
              if (mode === "letters") [...w].forEach((ch) => { const l = document.createElement("span"); l.className = "sf-l"; l.style.setProperty("--i", i++); l.textContent = ch; ws.appendChild(l); });
              else { ws.style.setProperty("--i", i++); ws.textContent = w; }
              frag.appendChild(ws);
            });
            c.replaceWith(frag);
          } else if (c.nodeType === 1 && !/^(BR|SVG|IMG)$/.test(c.tagName)) walk(c);
        });
      };
      walk(el);
    }
    function cascadeTarget(root) {
      const q = [root];
      while (q.length) { const n = q.shift(); const kids = [...n.children].filter((k) => !/^(H1|H2|H3|P|SCRIPT)$/.test(k.tagName)); if (n !== root && kids.length >= 3) return kids; q.push(...n.children); }
      return [];
    }
    function prep(el) {
      const fx = el.dataset.fx;
      if (fx === "words" || fx === "letters") el.querySelectorAll("h1,h2,h3").forEach((h) => split(h, fx));
      if (fx === "cascade" && !el.dataset.casc) { el.dataset.casc = "1"; cascadeTarget(el).forEach((k, i) => { k.classList.add("sf-c"); k.style.setProperty("--i", i); }); }
    }
    function frame() {
      ticking = false;
      const vh = window.innerHeight || 800;
      live.forEach((el) => {
        if (!el.isConnected) return;
        const r = el.getBoundingClientRect(); if (r.bottom < -200 || r.top > vh + 200) return;
        const p = (r.top + r.height / 2 - vh / 2) / vh;
        if (el.dataset.px) el.style.setProperty("--py", (-p * (+el.dataset.px / 100) * r.height).toFixed(1) + "px");
        if (el.dataset.drift) el.style.translate = `0 ${(p * +el.dataset.drift * 3).toFixed(1)}px`;
        if (el.dataset.mqscroll !== undefined) el.style.setProperty("--mq-x", (-(p + 1) * 25 * (el.dataset.mqscroll === "right" ? -1 : 1)).toFixed(2) + "%");
      });
    }
    const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(frame); } };
    function start(root, opts) {
      opts = opts || {};
      if (io) { io.disconnect(); io = null; }
      live = [];
      const on = !reduced() && opts.enabled !== false;
      root.classList.toggle("motion-on", on);
      if (!on) return;
      const items = [...root.querySelectorAll(".sf-m[data-fx]")];
      items.forEach(prep);
      if (opts.editing) items.forEach((el) => el.classList.add("in"));
      else if ("IntersectionObserver" in window) {
        io = new IntersectionObserver((ents) => ents.forEach((e) => {
          if (e.isIntersecting) { e.target.classList.add("in"); if (!e.target.hasAttribute("data-again")) io.unobserve(e.target); }
          else if (e.target.hasAttribute("data-again") && e.boundingClientRect.top > 0) e.target.classList.remove("in");
        }), { threshold: 0.15, rootMargin: "0px 0px -6% 0px" });
        items.forEach((el) => io.observe(el));
      } else items.forEach((el) => el.classList.add("in"));
      live = [...root.querySelectorAll("[data-px],.sf-m[data-drift],[data-mqscroll]")];
      if (!bound) { bound = true; document.addEventListener("scroll", onScroll, { capture: true, passive: true }); window.addEventListener("resize", onScroll, { passive: true }); }
      frame();
    }
    function replay(el) {
      if (!el || !el.closest(".motion-on")) return;
      el.classList.add("sf-reset"); el.classList.remove("in"); void el.offsetWidth;
      el.classList.remove("sf-reset"); void el.offsetWidth;
      requestAnimationFrame(() => el.classList.add("in"));
    }
    return { start, replay, reduced };
  })();

  function themeClass(t) { t = t || {}; return bgVars(t.bg, "tx") ? " sf-tex" + (isTex(t.bg.src) ? " tex" : "") : ""; }

  function themeStyle(theme) {
    const t = theme || {}, color = /^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "#e0216f";
    const f = themeFonts(t);
    const r = { soft: "14px", round: "26px", sharp: "2px" }[t.corners] || "14px";
    const n = parseInt(color.slice(1), 16), L = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    const q = (x) => `'${x}', ${fallback(x)}`;
    const br = has(t, "btnr") ? clampN(t.btnr, 0, 40, 11) : null;
    const pg = okHex(t.pagebg), ink = okHex(t.ink), cd = okHex(t.card);
    const pal = `${pg ? `--bg:${pg};` : ""}${ink ? `--fg:${ink};--sub:color-mix(in srgb,${ink} 70%,${pg || "transparent"});--line:color-mix(in srgb,${ink} 14%,transparent);` : ""}${cd ? `--card:${cd};` : ""}`;
    return `${pal}${br !== null ? `--btn-r:${br >= 40 ? "999px" : br + "px"};` : ""}--b:${color};--on-b:${L > 0.62 ? "#17171b" : "#fff"};--sf-font:${q(f.body)};--sf-head:${q(f.head)};--sf-r:${r};--sf-h:${f.hw};--sf-ls:${["Serif", "Mono", "Script"].includes((fontInfo(f.head) || [, "Sans"])[1]) ? "-.01em" : f.hw <= 400 ? "0" : "-.035em"};${bgVars(t.bg, "tx")}`;
  }

  /* ---------- per-block style: fonts, colors, button shape and corner roundness ---------- */
  const okHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || "")) ? c : "";
  const BTN_TYPES = ["hero", "imagetext", "featured", "button", "newsletter", "map"];
  function styleVars(st) {
    if (!st || typeof st !== "object") return { v: "", c: "" };
    let v = "", c = "";
    const head = okFont(st.head), body = okFont(st.body);
    if (head) { const hw = (fontInfo(head) || [, , 700])[2]; v += `--sf-head:'${head}', ${fallback(head)};--sf-h:${hw};--sf-ls:${["Serif", "Mono", "Script"].includes((fontInfo(head) || [, "Sans"])[1]) ? "-.01em" : hw <= 400 ? "0" : "-.035em"};`; }
    if (body) v += `--sf-font:'${body}', ${fallback(body)};`;
    const ink = okHex(st.ink); if (ink) { v += `--fg:${ink};--sub:color-mix(in srgb,${ink} 72%,transparent);`; c += " ink"; }
    const bgc = okHex(st.bgc); if (bgc) { v += `--blk-bg:${bgc};`; c += " bgc"; }
    const card = okHex(st.card); if (card) v += `--card:${card};`;
    const bb = okHex(st.btnbg), bi = okHex(st.btnink);
    if (bb) v += `--btn-bg:${bb};`; if (bi) v += `--btn-ink:${bi};`;
    if (has(st, "btnr")) { const r = clampN(st.btnr, 0, 40, 10); v += `--btn-r:${r >= 40 ? "999px" : r + "px"};`; }
    if (has(st, "r")) v += `--sf-r:${clampN(st.r, 0, 40, 14)}px;`;
    return { v, c };
  }
  function wrapStyle(st, inner) { const s = styleVars(st); return s.v ? `<div class="sf-st${s.c}" style="${s.v}">${inner}</div>` : inner; }
  /* Loads the Google Fonts that single blocks ask for. */
  function loadBlockFonts(layout, doc) {
    doc = doc || document; const fams = new Set();
    (layout && layout.blocks || []).forEach((b) => { const st = b.props && b.props.st; if (st) [st.head, st.body].forEach((f) => { if (okFont(f)) fams.add(okFont(f)); }); });
    fams.forEach((f) => { const h = fontHref([f]).replace(/family=([^&]+)/, (m, x) => "family=" + x + (fontInfo(f) && fontInfo(f)[2] === 400 ? "" : ":wght@400;700;800")); if (!doc.querySelector(`link[data-font="${h}"]`)) { const l = doc.createElement("link"); l.rel = "stylesheet"; l.href = h; l.dataset.font = h; doc.head.appendChild(l); } });
  }

  function renderBlocks(layout, ctx, opts) {
    opts = opts || {};
    return (layout.blocks || []).filter((b) => B[b.type] && (opts.editing || !b.hidden)).map((b) => {
      let inner = "";
      try { inner = B[b.type].render({ ...B[b.type].defaults(), ...(b.props || {}) }, ctx); } catch (e) { inner = ""; }
      inner = wrapStyle(b.props && b.props.st, wrapBg(b.props && b.props.bg, wrapMotion(b.props && b.props.motion, inner)));
      return opts.editing ? `<div class="sf-block${b.hidden ? " is-hidden" : ""}" data-block="${esc(b.id)}">${inner}</div>` : inner;
    }).join("");
  }

  window.InkaBlocks = { BTN_TYPES, loadBlockFonts, okHex, SEPS, MOTION_FX, EASES, Motion, TEXTURES, isTex, BG_MODES, bgMode, bgVars, themeClass, videoEmbed, B, ORDER, THEMES, FONTS, FONT_GROUPS, PAIRINGS, themeFonts, fontHref, loadFonts, okFont, PRESET_IMAGES, defaultLayout, renderBlocks, themeStyle, productPic, safeImg, uid, esc };
})();
