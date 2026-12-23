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

  function productCard(p, ctx) {
    const C = Inka.CATALOG[p.blank]; if (!C) return "";
    return `<button class="sf-card" type="button" data-p="${esc(p.id)}">${productPic(p, p.colors[0], ctx)}<b>${esc(p.name)}</b><span>${esc(C.name)} · ${Inka.money(p.price_cents)}${ctx.showFrom !== false ? `, as low as ${Inka.money(Inka.unitPrice(p.price_cents, 144))}` : ""}</span></button>`;
  }
  function productPic(p, color, ctx) {
    const C = Inka.CATALOG[p.blank], col = C.img[color] ? color : p.colors[0];
    const art = p.art_url ? safeImg(p.art_url) || (ctx && ctx.allowAnyArt ? p.art_url : "") : "";
    return `<div class="sf-pic${p.blank === "tote" ? " tote" : ""}"><img src="${ctx.base}img/${C.img[col]}.webp" alt="${esc(p.name)} in ${esc(Inka.COLOR_NAMES[col])}" loading="lazy">${art ? `<img class="u" src="${esc(art)}" alt="">` : ""}</div>`;
  }
  const imgSrc = (u, ctx) => { const s = safeImg(u); return s && s.startsWith("img/") ? ctx.base + s : s; };

  /* ---------- Block types ---------- */
  const B = {};
  B.announcement = {
    label: "Announcement bar", group: "Basics", icon: "M4 9h16M4 15h10",
    fields: [{ k: "text", t: "text", label: "Message" }, { k: "link", t: "link", label: "Link (optional)" }],
    defaults: () => ({ text: "Free local pickup on every order", link: "" }),
    render: (p) => `<div class="sf-ann">${p.link ? `<a href="${esc(safeLink(p.link))}">${esc(p.text)}</a>` : esc(p.text)}</div>`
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
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "cols", t: "select", label: "Columns on desktop", options: [["2", "2"], ["3", "3"], ["4", "4"]] }, { k: "limit", t: "select", label: "Show", options: [["0", "All products"], ["3", "First 3"], ["4", "First 4"], ["6", "First 6"], ["8", "First 8"]] }],
    defaults: () => ({ heading: "Shop", cols: "3", limit: "0" }),
    render: (p, ctx) => {
      const n = +p.limit || 0, list = n ? ctx.products.slice(0, n) : ctx.products;
      return `<section class="sf-sec sf-wrap" id="shop"><div class="sf-sh"><h2>${esc(p.heading)}</h2><span>${ctx.products.length} ${ctx.products.length === 1 ? "item" : "items"}</span></div>${list.length ? `<div class="sf-grid c${esc(p.cols || "3")}">${list.map((x) => productCard(x, ctx)).join("")}</div>` : `<div class="sf-empty">${ctx.editing ? "Your products show up here. Add some under Products in your dashboard." : "New products are on the way. Check back soon."}</div>`}</section>`;
    }
  };
  B.featured = {
    label: "Featured product", group: "Selling", icon: "M4 5h8v14H4zM15 8h5M15 12h5M15 16h3",
    fields: [{ k: "product", t: "product", label: "Product" }, { k: "heading", t: "text", label: "Headline (optional)" }, { k: "text", t: "textarea", label: "Text" }, { k: "button", t: "text", label: "Button label" }, { k: "side", t: "select", label: "Photo side", options: [["left", "Left"], ["right", "Right"]] }],
    defaults: () => ({ product: "", heading: "", text: "Our best seller. Soft, heavyweight cotton with a print that lasts.", button: "Order now", side: "left" }),
    render: (p, ctx) => {
      const prod = ctx.products.find((x) => x.id === p.product) || ctx.products[0];
      if (!prod) return `<section class="sf-sec sf-wrap"><div class="sf-empty">${ctx.editing ? "Pick a product to feature. Add products in your dashboard first." : ""}</div></section>`;
      return `<section class="sf-sec sf-wrap"><div class="sf-split ${p.side === "right" ? "rev" : ""}"><button type="button" class="sf-feat-pic" data-p="${esc(prod.id)}" aria-label="${esc(prod.name)}">${productPic(prod, prod.colors[0], ctx)}</button><div><h2>${esc(p.heading || prod.name)}</h2><p class="sf-price">${Inka.money(prod.price_cents)} <span>as low as ${Inka.money(Inka.unitPrice(prod.price_cents, 144))} in bulk</span></p>${p.text ? `<p>${nl(p.text)}</p>` : ""}${p.button ? `<button type="button" class="sf-btn" data-p="${esc(prod.id)}">${esc(p.button)}</button>` : ""}</div></div></section>`;
    }
  };
  B.imagetext = {
    label: "Image with text", group: "Content", icon: "M3 6h8v12H3zM14 8h7M14 12h7M14 16h4",
    fields: [{ k: "image", t: "image", label: "Image" }, { k: "heading", t: "text", label: "Heading" }, { k: "text", t: "textarea", label: "Text" }, { k: "button", t: "text", label: "Button label" }, { k: "link", t: "link", label: "Button link" }, { k: "side", t: "select", label: "Image side", options: [["left", "Left"], ["right", "Right"]] }],
    defaults: () => ({ image: "img/hoodies.webp", heading: "Need something custom?", text: "Pick any product, then describe your design in the order notes. You get a proof before anything prints.", button: "Start an order", link: "#shop", side: "left" }),
    render: (p, ctx) => { const img = imgSrc(p.image, ctx); return `<section class="sf-sec sf-wrap"><div class="sf-split ${p.side === "right" ? "rev" : ""}"><div class="sf-imgbox">${img ? `<img src="${esc(img)}" alt="" loading="lazy">` : ""}</div><div><h2>${esc(p.heading)}</h2>${p.text ? `<p>${nl(p.text)}</p>` : ""}${btn(p.button, p.link)}</div></div></section>`; }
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
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Questions", item: [{ k: "q", t: "text", label: "Question" }, { k: "a", t: "textarea", label: "Answer" }], add: { q: "New question", a: "" } }],
    defaults: () => ({ heading: "Questions", items: [{ q: "How long does an order take?", a: "Most orders ship 7 to 10 business days after you approve the proof." }, { q: "Is there a minimum?", a: "No minimum. Bulk discounts start at 12 pieces." }, { q: "Can I mix sizes?", a: "Yes. Sizes in the same style count together toward the bulk price." }] }),
    render: (p) => `<section class="sf-sec sf-wrap sf-faq"><h2>${esc(p.heading)}</h2>${(p.items || []).filter((x) => x && typeof x === "object").map((x) => `<details><summary>${esc(x.q)}</summary><p>${nl(x.a)}</p></details>`).join("")}</section>`
  };
  B.testimonials = {
    label: "Customer quotes", group: "Content", icon: "M7 10h4v6H5v-4a4 4 0 0 1 2-3.5M16 10h4v6h-6v-4a4 4 0 0 1 2-3.5",
    fields: [{ k: "heading", t: "text", label: "Heading" }, { k: "items", t: "list", label: "Quotes from your customers", item: [{ k: "quote", t: "textarea", label: "What they said" }, { k: "name", t: "text", label: "Name" }], add: { quote: "", name: "" } }],
    defaults: () => ({ heading: "What customers say", items: [{ quote: "Add a real quote from one of your customers here.", name: "Customer name" }] }),
    render: (p) => `<section class="sf-sec sf-wrap"><div class="sf-sh"><h2>${esc(p.heading)}</h2></div><div class="sf-quotes">${(p.items || []).filter((x) => x && typeof x === "object").map((x) => `<figure><blockquote>${nl(x.quote)}</blockquote>${x.name ? `<figcaption>${esc(x.name)}</figcaption>` : ""}</figure>`).join("")}</div></section>`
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
  B.spacer = {
    label: "Space", group: "Basics", icon: "M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4",
    fields: [{ k: "size", t: "select", label: "Height", options: [["s", "Small"], ["m", "Medium"], ["l", "Large"]] }, { k: "line", t: "toggle", label: "Show a divider line" }],
    defaults: () => ({ size: "m", line: false }),
    render: (p) => `<div class="sf-space ${esc(p.size || "m")}">${p.line ? '<hr class="sf-wrap">' : ""}</div>`
  };

  const ORDER = ["hero", "products", "featured", "bulk", "countdown", "imagetext", "text", "steps", "faq", "testimonials", "contact", "announcement", "spacer"];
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

  function themeStyle(theme) {
    const t = theme || {}, color = /^#[0-9a-f]{6}$/i.test(t.color || "") ? t.color : "#e0216f";
    const fonts = { modern: "Archivo, system-ui, sans-serif", classic: "Georgia, 'Times New Roman', serif", bold: "Archivo, system-ui, sans-serif", mono: "'Courier New', ui-monospace, monospace" };
    const r = { soft: "14px", round: "26px", sharp: "2px" }[t.corners] || "14px";
    // Readable text on the brand color
    const n = parseInt(color.slice(1), 16), L = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    return `--b:${color};--on-b:${L > 0.62 ? "#17171b" : "#fff"};--sf-font:${fonts[t.font] || fonts.modern};--sf-r:${r};--sf-h:${t.font === "bold" ? 900 : 800};--sf-ls:${t.font === "classic" || t.font === "mono" ? "-.01em" : "-.035em"}`;
  }

  function renderBlocks(layout, ctx, opts) {
    opts = opts || {};
    return (layout.blocks || []).filter((b) => B[b.type] && (opts.editing || !b.hidden)).map((b) => {
      let inner = "";
      try { inner = B[b.type].render({ ...B[b.type].defaults(), ...(b.props || {}) }, ctx); } catch (e) { inner = ""; }
      return opts.editing ? `<div class="sf-block${b.hidden ? " is-hidden" : ""}" data-block="${esc(b.id)}">${inner}</div>` : inner;
    }).join("");
  }

  window.InkaBlocks = { B, ORDER, THEMES, PRESET_IMAGES, defaultLayout, renderBlocks, themeStyle, productPic, safeImg, uid, esc };
})();
