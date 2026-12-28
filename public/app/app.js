/* Inkasaurus app: talks to the Cloudflare server code in _worker.js.
   If that server isn't there (a plain preview, or the database isn't connected yet),
   it falls back to demo mode, which saves accounts only in this browser. */
(function () {
  const PLANS = { starter: "Starter", growth: "Growth", pro: "Pro" };
  const EDITABLE = ["name", "kind", "look", "brand_color", "sections", "blanks", "contact_email", "policy"];

  const slugify = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-shop";
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

  /* ---------- Built-in blank catalog (matches CATALOG in _worker.js) ---------- */
  const CATALOG = {
    "classic-tee": { name: "Classic tee", sub: "100% cotton, 5.3 oz", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white", "black", "royal", "charcoal"], img: { white: "tee-white", black: "tee-black", royal: "tee-royal", charcoal: "tee-charcoal" }, suggested: 2400 },
    "long-sleeve": { name: "Long sleeve tee", sub: "100% cotton, 6.1 oz", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white"], img: { white: "longsleeve-white" }, suggested: 3000 },
    "hoodie": { name: "Pullover hoodie", sub: "Cotton/poly fleece, 8 oz", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white", "heather"], img: { white: "hoodie-white", heather: "hoodie-heather" }, suggested: 4800 },
    "tote": { name: "Canvas tote", sub: "12 oz cotton canvas", sizes: ["One size"], colors: ["natural"], img: { natural: "tote-white" }, suggested: 1800 },
    "polo": { name: "Polo shirt", sub: "Pique knit, 6.5 oz", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["navy"], img: { navy: "polo-navy" }, suggested: 3800 },
    "quarter-zip": { name: "Quarter-zip fleece", sub: "Polyester microfleece", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["forest"], img: { forest: "quarterzip-forest" }, suggested: 5400 },
    "softshell": { name: "Softshell jacket", sub: "Water-resistant, fleece lined", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["black"], img: { black: "softshell-black" }, suggested: 8200 },
    "oxford": { name: "Oxford shirt", sub: "Cotton oxford, button-down collar", sizes: ["S", "M", "L", "XL", "2XL"], colors: ["lightblue"], img: { lightblue: "oxford-lightblue" }, suggested: 4800 },
    "cap": { name: "Dad cap", sub: "Washed cotton twill, adjustable", sizes: ["One size"], colors: ["navy"], img: { navy: "cap-navy" }, suggested: 2600 },
    "tumbler": { name: "Insulated tumbler", sub: "20 oz stainless steel", sizes: ["20 oz"], colors: ["navy"], img: { navy: "tumbler-navy" }, suggested: 3000 }
  };
  const COLOR_NAMES = { white: "White", black: "Black", royal: "Royal blue", natural: "Natural", charcoal: "Charcoal", heather: "Heather grey", navy: "Navy", forest: "Forest green", lightblue: "Light blue" };
  const COLOR_HEX = { white: "#ffffff", black: "#1a1a1a", royal: "#2f55c9", natural: "#efe8d8", charcoal: "#3f3f42", heather: "#a3a3a3", navy: "#1f2b47", forest: "#1f4a33", lightblue: "#a9c2e3" };
  const TIERS = [[144, 0.30], [48, 0.20], [12, 0.10], [1, 0]];
  const unitPrice = (base, qty) => Math.round(base * (1 - (TIERS.find((t) => qty >= t[0]) || [1, 0])[1]));
  /* Describes any product, built-in blank or supplier style, the same way: colors with photo and sizes. */
  function spec(p) {
    const sup = p && p.supplier;
    if (sup && sup.colors) return { name: (sup.brand + " " + sup.style).trim(), sub: sup.title || "", supplier: true, colors: sup.colors.map((c) => ({ key: c.name, name: c.name, hex: c.hex, img: c.img, sizes: c.sizes })) };
    const c = CATALOG[p && p.blank] || CATALOG["classic-tee"];
    return { name: c.name, sub: c.sub, supplier: false, tote: p && p.blank === "tote", kind: CATALOG[p && p.blank] ? p.blank : "classic-tee", colors: c.colors.map((k) => ({ key: k, name: COLOR_NAMES[k], hex: COLOR_HEX[k], img: "img/" + c.img[k] + ".webp", sizes: c.sizes })) };
  }
  const colorOf = (p, key) => { const sp = spec(p); return sp.colors.find((c) => c.key === key) || sp.colors[0]; };
  const INK_BREAKS = [1, 12, 48, 144];
  const inkExtra = (ink, qty) => { if (!ink || !Array.isArray(ink.extra)) return 0; let k = 0; INK_BREAKS.forEach((b, i) => { if (qty >= b) k = i; }); return ink.extra[k] || 0; };
  const unitWithInk = (p, qty, inks) => unitPrice(p.price_cents, qty) + (p.ink && inks > 1 ? (inks - 1) * inkExtra(p.ink, qty) : 0);
  const money = (c) => (c < 0 ? "−$" : "$") + (Math.abs(c) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/\.00$/, "");
  const STATUSES = [["new", "New"], ["proof_sent", "Proof sent"], ["approved", "Approved"], ["paid", "Paid"], ["printing", "Printing"], ["shipped", "Shipped"], ["canceled", "Canceled"]];


  /* ---------- Color picker: preset swatches, full color wheel and hex box ---------- */
  const PALETTE = ["#e0216f", "#ff4f8b", "#e5501b", "#f5a524", "#f5c518", "#1f7a4d", "#2fb57a", "#0b8fd6", "#2f55c9", "#6b4ce0", "#7a3e1d", "#17171b"];
  function colorPicker(host, value, onChange, label) {
    const id = "cp" + Math.random().toString(36).slice(2, 7);
    const norm = (v) => (/^#?[0-9a-f]{6}$/i.test(v || "") ? "#" + v.replace("#", "").toLowerCase() : null);
    let cur = norm(value) || "#e0216f";
    host.innerHTML = `<div class="cp" role="group" aria-label="${label || "Color"}">
      <div class="cp-sw">${PALETTE.map((c) => `<button type="button" data-c="${c}" style="--s:${c}" aria-label="${c}" title="${c}"></button>`).join("")}
        <label class="cp-any" title="Pick any color"><input type="color" id="${id}" value="${cur}" aria-label="Pick any color"></label></div>
      <div class="cp-row"><span class="cp-now" style="background:${cur}"></span><label for="${id}h">Hex</label><input id="${id}h" class="cp-hex" value="${cur}" maxlength="7" spellcheck="false" autocomplete="off"></div></div>`;
    const wheel = host.querySelector("input[type=color]"), hex = host.querySelector(".cp-hex"), now = host.querySelector(".cp-now");
    const set = (v, from) => {
      const c = norm(v); if (!c) return;
      cur = c; now.style.background = c; if (from !== "hex") hex.value = c; if (from !== "wheel") wheel.value = c;
      host.querySelectorAll("[data-c]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.c === c));
      hex.classList.remove("bad"); onChange(c, from);
    };
    host.querySelectorAll("[data-c]").forEach((b) => { b.setAttribute("aria-pressed", b.dataset.c === cur); b.onclick = () => set(b.dataset.c, "swatch"); });
    wheel.addEventListener("input", () => set(wheel.value, "wheel"));
    hex.addEventListener("input", () => { if (norm(hex.value)) set(hex.value, "hex"); else hex.classList.add("bad"); });
    hex.addEventListener("blur", () => { hex.value = cur; hex.classList.remove("bad"); });
  }

  /* ---------- Demo mode: saved in this browser only ---------- */
  const LS = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    del(k) { try { localStorage.removeItem(k); } catch (e) {} }
  };
  const hash = async (p) => { try { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("inka:" + p)); return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, "0")).join(""); } catch (e) { return "x" + p.length; } };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
  const demo = {
    async signUp(email, password, meta) {
      const users = LS.get("inka_users", {});
      if (users[email]) return { error: { message: "An account with this email already exists. Try logging in." } };
      users[email] = { id: uid(), email, pw: await hash(password), meta };
      LS.set("inka_users", users);
      LS.set("inka_session", { id: users[email].id, email, user_metadata: meta });
      return { session: true, error: null };
    },
    async signIn(email, password) {
      const u = LS.get("inka_users", {})[email];
      if (!u || u.pw !== (await hash(password))) return { error: { message: "That email and password don’t match an account." } };
      LS.set("inka_session", { id: u.id, email, user_metadata: u.meta });
      return { error: null };
    },
    async signOut() { LS.del("inka_session"); },
    async user() { return LS.get("inka_session", null); },
    async requestReset() { return { error: null, emailConfigured: false }; },
    async updatePassword(password) {
      const s = LS.get("inka_session", null), users = LS.get("inka_users", {});
      if (s && users[s.email]) { users[s.email].pw = await hash(password); LS.set("inka_users", users); }
      return { error: null };
    },
    async getShop(id) { return LS.get("inka_shop_" + id, null); },
    async getRole() { return "owner"; },
    async reports() { return { error: { message: "Preview only." } }; }, async calendar() { return { error: { message: "Preview only." } }; }, async scheduleOrder() { return { error: { message: "Preview only." } }; }, async setCapacity() { return { error: { message: "Preview only." } }; }, async addExpense() { return { error: { message: "Preview only." } }; }, async deleteExpense() { return {}; }, async listAutomations() { return { automations: [], pro: true }; }, async saveAutomation() { return { error: { message: "Preview only." } }; }, async deleteAutomation() { return {}; }, async listBatches() { return { batches: [], pro: true }; }, async createBatch() { return { error: { message: "Preview only." } }; }, async getBatch() { return { error: { message: "Preview only." } }; }, async batchStatus() { return { error: { message: "Preview only." } }; }, async updateBatch() { return {}; }, async deleteBatch() { return {}; }, async listQuotes() { return { quotes: [], pro: true }; }, async getQuote() { return { error: { message: "Preview only." } }; }, async saveQuote() { return { error: { message: "Preview only." } }; }, async sendQuote() { return { error: { message: "Preview only." } }; }, async deleteQuote() { return {}; }, async listTeams() { return { teams: [], pro: true }; }, async saveTeam() { return { error: { message: "Preview only." } }; }, async deleteTeam() { return {}; }, async teamSummary() { return { error: { message: "Preview only." } }; },
    async listTasks() { return { tasks: [], pro: true }; }, async addTask() { return { error: { message: "Preview only." } }; }, async updateTask() { return {}; }, async deleteTask() { return {}; }, async members() { return { members: [], me: "", owner: true }; },
    async commissions() { return { error: { message: "Preview only." } }; }, async setRate() { return { error: { message: "Preview only." } }; }, async setRep() { return { error: { message: "Preview only." } }; },
    async texting() { return { pro: true, available: false, on: false, used: 0, limit: 500, owner: true }; }, async setTexting() { return { error: { message: "Preview only." } }; }, async sendText() { return { error: { message: "Preview only." } }; },
 async getReminders() { return { reminders: { proofs: true, proof_days: 2, unpaid: true, unpaid_days: 3, carts: true }, pro: true, role: "owner" }; }, async saveReminders() { return { error: { message: "Preview only." } }; }, async payOrder() { return { error: { message: "Preview only." } }; },
    async getDomain() { return { demo: true }; }, async setDomain() { return { error: { message: "Preview only." } }; }, async removeDomain() { return {}; },
    async partnerProfile() { return { profile: { on: false, city: "", state: "", methods: [], turnaround: 10, min_qty: 12, about: "" }, methods: { screen: "Screen print", embroidery: "Embroidery", dtf: "DTF", dtg: "DTG" }, demo: true }; },
    async savePartnerProfile() { return { error: { message: "The partner network works on the live site, not in this preview." } }; },
    async listPartners() { return { partners: [] }; }, async sendJob() { return { error: { message: "Preview only." } }; }, async listJobs() { return { jobs: [] }; }, async getJob() { return { error: { message: "Preview only." } }; }, async jobAction() { return { error: { message: "Preview only." } }; },
    async listStaff() { return { role: "owner", seats: 3, used: 1, owner: "you", me: "you", members: [], demo: true }; },
    async inviteStaff() { return { error: { message: "Team invites work on the live site, not in this preview." } }; },
    async removeStaff() { return {}; }, async getInvite() { return { error: { message: "Invites work on the live site." } }; }, async acceptInvite() { return { error: { message: "Invites work on the live site." } }; },
    async createShop(id, shop) {
      const s = LS.get("inka_session", {}) || {};
      const row = { ...pick(shop, EDITABLE), slug: slugify(shop.name), plan: (s.user_metadata && s.user_metadata.plan) || shop.plan || "starter", status: "trialing", trial_ends_at: new Date(Date.now() + 14 * 864e5).toISOString(), created_at: new Date().toISOString() };
      LS.set("inka_shop_" + id, row);
      return { data: row, error: null };
    },
    async updateShop(id, changes) {
      const c = pick(changes, EDITABLE);
      if (c.name) c.slug = slugify(c.name);
      const row = { ...LS.get("inka_shop_" + id, {}), ...c };
      LS.set("inka_shop_" + id, row);
      return { data: row, error: null };
    },
    /* products / orders / customers, saved in this browser */
    _sid() { const s = LS.get("inka_session", null); return s && s.id; },
    async listProducts() { return { products: LS.get("inka_products_" + this._sid(), []) }; },
    async saveProduct(id, p) {
      const k = "inka_products_" + this._sid(), all = LS.get(k, []);
      const cat = p.supplier ? { colors: p.supplier.colors.map((c) => c.name) } : CATALOG[p.blank]; if (!cat) return { error: { message: "Pick a blank from the catalog." } };
      if (!p.name || p.name.trim().length < 2) return { error: { message: "Give the product a name." } };
      const colors = (p.colors || []).filter((c) => cat.colors.includes(c)); if (!colors.length) return { error: { message: "Pick at least one color." } };
      if (!(p.price_cents >= 100 && p.price_cents <= 100000)) return { error: { message: "Set a price between $1 and $1,000." } };
      const old = all.find((x) => x.id === id);
      const row = { ...(old || { id: uid(), active: 1, art_url: null }), name: p.name.trim(), description: (p.description || "").trim(), blank: p.supplier ? "supplier" : p.blank, colors, price_cents: Math.round(p.price_cents), supplier: p.supplier ? { ...p.supplier, colors: p.supplier.colors.filter((c) => colors.includes(c.name)) } : null };
      if (p.art) row.art_url = p.art; if ("active" in p) row.active = p.active ? 1 : 0;
      LS.set(k, old ? all.map((x) => (x.id === id ? row : x)) : [row, ...all]);
      return { product: row };
    },
    async deleteProduct(id) { const k = "inka_products_" + this._sid(); LS.set(k, LS.get(k, []).filter((x) => x.id !== id)); return {}; },
    _orders() { return LS.get("inka_orders_" + this._sid(), []); },
    async listOrders() { return { orders: this._orders().map((o) => ({ ...o, qty: o.items.reduce((a, i) => a + i.qty, 0) })) }; },
    async getOrder(id) { const o = this._orders().find((x) => x.id === id); return o ? { order: o } : { error: { message: "Order not found." } }; },
    async setTracking() { return { error: { message: "Tracking numbers work on the live site." } }; },
    async uploadCustomerArt(slug, data) { return { id: uid(), url: data }; }, async requestQuote() { return { ok: true }; }, async saveCart() { return { ok: false }; }, async getSavedCart() { return { error: { message: "Preview only." } }; },
    async sendProof() { return { error: { message: "Proofs work on the live site, not in this preview." } }; },
    async quote(slug, body) { const st = await this.getStore(slug); let sub = 0; for (const it of body.items || []) { const p = (st.products || []).find((x) => x.id === it.product_id); if (!p) continue; const q = Object.values(it.sizes || {}).reduce((a, n) => a + n, 0); sub += unitPrice(p.price_cents, q) * q; } return { quote: { method: "arrange", subtotal: sub, discount: 0, shipping: 0, tax: 0, total: sub, coupon_error: body.coupon ? "Codes work on the live site." : null } }; },
    async getCheckout() { return { checkout: LS.get("inka_checkout_" + this._sid(), { pickup: false, flat: false, flat_cents: 0, free_over_cents: 0, tax_mode: "none", tax_rate: 0, tax_label: "Sales tax", pickup_note: "" }) }; },
    async saveCheckout(c) { const v = { pickup: !!c.pickup, pickup_note: c.pickup_note || "", flat: !!c.flat, flat_cents: c.flat_cents || 0, free_over_cents: c.free_over_cents || 0, tax_mode: c.tax_mode, tax_rate: +c.tax_rate || 0, tax_label: c.tax_label || "Sales tax" }; LS.set("inka_checkout_" + this._sid(), v); return { checkout: v }; },
    async listCoupons() { return { coupons: [] }; },
    async createCoupon() { return { error: { message: "Coupons work on the live site, not in this preview." } }; },
    async setCoupon() { return {}; }, async deleteCoupon() { return {}; },
    async setOrderStatus(id, status) { const k = "inka_orders_" + this._sid(), all = LS.get(k, []); const o = all.find((x) => x.id === id); if (!o) return { error: { message: "Order not found." } }; o.status = status; LS.set(k, all); return { order: o }; },
    async listCustomers() {
      const m = {};
      for (const o of this._orders()) { const c = m[o.email] || (m[o.email] = { id: o.email, name: o.customer, email: o.email, phone: o.phone || "", orders: 0, spent_cents: 0, last_order: 0 }); c.orders++; if (o.status !== "canceled") c.spent_cents += o.total_cents; c.last_order = Math.max(c.last_order, o.created_at); }
      return { customers: Object.values(m).sort((a, b) => b.last_order - a.last_order) };
    },
    async getStore(slug) {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i); if (!k.startsWith("inka_shop_")) continue;
        const sh = LS.get(k, null); if (sh && sh.slug === slug) { const owner = k.slice(10); return { shop: sh, layout: LS.get("inka_layout_pub_" + owner, null), products: LS.get("inka_products_" + owner, []).filter((p) => p.active), owner }; }
      }
      return { error: { message: "We couldn’t find that store.", status: 404 } };
    },
    async getLayout() { return { draft: LS.get("inka_layout_draft_" + this._sid(), null), published: LS.get("inka_layout_pub_" + this._sid(), null) }; },
    async saveLayout(layout) { if (JSON.stringify(layout).length > 4e6) return { error: { message: "This page is too large for the preview. Remove an image." } }; LS.set("inka_layout_draft_" + this._sid(), layout); return { ok: true }; },
    async publishLayout(layout) { LS.set("inka_layout_draft_" + this._sid(), layout); LS.set("inka_layout_pub_" + this._sid(), layout); return { ok: true }; },
    async uploadImage(dataUrl) { return { url: dataUrl }; },
    async deleteAccount(password) {
      const s = LS.get("inka_session", null); if (!s) return { error: { message: "Please log in again." } };
      const users = LS.get("inka_users", {}), u = users[s.email];
      if (!u || u.pw !== (await hash(password))) return { error: { message: "That password isn’t right." } };
      delete users[s.email]; LS.set("inka_users", users);
      ["inka_shop_", "inka_products_", "inka_orders_", "inka_layout_draft_", "inka_layout_pub_"].forEach((k) => LS.del(k + s.id));
      LS.del("inka_session"); return { ok: true };
    },
    async subscribe(slug, email) {
      const st = await this.getStore(slug); if (st.error) return st;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { error: { message: "Please enter a valid email address." } };
      const k = "inka_subs_" + st.owner, all = LS.get(k, []);
      if (!all.some((x) => x.email === email.toLowerCase())) all.unshift({ email: email.toLowerCase(), created_at: Date.now() });
      LS.set(k, all); return { ok: true };
    },
    async listSubscribers() { return { subscribers: LS.get("inka_subs_" + this._sid(), []) }; },
    async suppliers() { return { ss: { connected: false }, ready: false, demo: true }; },
    async connections() { return { demo: true, connections: {}, listings: [] }; },
    async connStart() { return { error: { message: "Connections work on the live site, not in this preview." } }; },
    async connSave() { return {}; }, async connOff() { return {}; }, async connSync() { return { added: 0 }; },
    async publishProduct() { return { error: { message: "Publishing works on the live site, not in this preview." } }; },
    async orderToQbo() { return { error: { message: "QuickBooks works on the live site, not in this preview." } }; },
    async connectSS() { return { error: { message: "Supplier connections work on the live site, not in this preview." } }; },
    async disconnectSS() { return {}; }, async searchSS() { return { styles: [] }; }, async styleSS() { return { error: { message: "Preview only." } }; },
    async payments() { return { available: false, connected: false, on: false, demo: true }; },
    async billing() { const s = LS.get("inka_shop_" + this._sid(), null) || {}; return { available: false, plan: s.plan || "starter", subscribed: false, open: true, trial_ends_at: s.trial_ends_at, prices: { starter: { month: 7900, year: 79000 }, growth: { month: 14900, year: 149000 }, pro: { month: 24900, year: 249000 } } }; },
    async billingCheckout() { return { error: { message: "Plans can be bought on the live site, not in this preview." } }; },
    async billingChange() { return { error: { message: "Preview only." } }; }, async billingPortal() { return { error: { message: "Preview only." } }; }, async billingConfirm() { return { error: { message: "Preview only." } }; },
    async connectPayments() { return { error: { message: "Card payments work on the live site, not in this preview." } }; },
    async confirmPaid() { return { error: { message: "Preview only." } }; },
    async placeOrder(slug, order) {
      const st = await this.getStore(slug); if (st.error) return st;
      const items = []; let total = 0;
      for (const it of order.items) { const p = st.products.find((x) => x.id === it.product_id); if (!p) return { error: { message: "One of those products is no longer available." } }; const qty = Object.values(it.sizes).reduce((a, n) => a + n, 0); const unit = unitPrice(p.price_cents, qty); total += unit * qty; items.push({ product_name: p.name, blank: p.blank, color: it.color, sizes: it.sizes, qty, unit_cents: unit, art_file_id: null, art_url: p.art_url, image: colorOf(p, it.color).img }); }
      const k = "inka_orders_" + st.owner, all = LS.get(k, []);
      const number = all.reduce((a, o) => Math.max(a, o.number), 1000) + 1;
      all.unshift({ id: uid(), number, status: "new", total_cents: total, notes: order.notes || "", created_at: Date.now(), customer: order.name, email: order.email.toLowerCase(), phone: order.phone || "", items });
      LS.set(k, all);
      return { order: { number, total_cents: total } };
    }
  };

  /* ---------- Live mode: Cloudflare (_worker.js + D1) ---------- */
  async function call(path, method, body) {
    try {
      const r = await fetch(path, { method: method || "GET", credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return { error: { message: data.error || "Something went wrong. Please try again.", status: r.status } };
      return data;
    } catch (e) { return { error: { message: "Can’t reach the server. Check your connection and try again." } }; }
  }
  let me = null;
  const loadMe = async () => { if (!me) me = await call("/api/me"); return me; };
  const real = {
    async signUp(email, password, meta) { const r = await call("/api/signup", "POST", { email, password, name: meta.full_name, kind: meta.kind, plan: meta.plan }); me = null; return { session: !!r.session, error: r.error || null }; },
    async signIn(email, password) { const r = await call("/api/login", "POST", { email, password }); me = null; return { error: r.error || null }; },
    async signOut() { await call("/api/logout", "POST", {}); me = null; },
    async user() { const r = await loadMe(); return (r && r.user) || null; },
    async requestReset(email) { const r = await call("/api/password/forgot", "POST", { email }); return { error: r.error || null, emailConfigured: !!r.email_configured }; },
    async updatePassword(password, token) { const r = await call("/api/password/reset", "POST", { password, token: token || "" }); me = null; return { error: r.error || null }; },
    async getShop() { const r = await loadMe(); return (r && r.shop) || null; },
    async getRole() { const r = await loadMe(); return (r && r.role) || "owner"; },
    async listStaff() { return call("/api/staff"); },
    async partnerProfile() { return call("/api/partner-profile"); },
    async savePartnerProfile(p) { return call("/api/partner-profile", "PUT", p); },
    async listPartners() { return call("/api/partners"); },
    async sendJob(orderId, partner_id, note) { return call("/api/orders/" + orderId + "/send", "POST", { partner_id, note }); },
    async listJobs(side) { return call("/api/jobs?side=" + side); },
    async getJob(id) { return call("/api/jobs/" + id); },
    async jobAction(id, body) { return call("/api/jobs/" + id, "PATCH", body); },
    async reports(from, to) { return call(`/api/reports?from=${from}&to=${to}`); },
    async calendar(from, to) { return call(`/api/calendar?from=${from}&to=${to}`); },
    async scheduleOrder(id, d) { return call("/api/calendar/order/" + id, "PUT", d); },
    async setCapacity(capacity) { return call("/api/calendar/settings", "PUT", { capacity }); },
    async addExpense(orderId, e) { return call(`/api/orders/${orderId}/expenses`, "POST", e); },
    async deleteExpense(orderId, id) { return call(`/api/orders/${orderId}/expenses/${id}`, "DELETE"); },
    async listAutomations() { return call("/api/automations"); },
    async saveAutomation(id, a) { return call(id ? "/api/automations/" + id : "/api/automations", id ? "PUT" : "POST", a); },
    async deleteAutomation(id) { return call("/api/automations/" + id, "DELETE"); },
    async listBatches() { return call("/api/batches"); },
    async createBatch(b) { return call("/api/batches", "POST", b); },
    async getBatch(id) { return call("/api/batches/" + id); },
    async batchStatus(id, status) { return call(`/api/batches/${id}/status`, "POST", { status }); },
    async updateBatch(id, b) { return call("/api/batches/" + id, "PUT", b); },
    async deleteBatch(id) { return call("/api/batches/" + id, "DELETE"); },
    async listQuotes() { return call("/api/quotes"); },
    async getQuote(id) { return call("/api/quotes/" + id); },
    async saveQuote(id, q) { return call(id ? "/api/quotes/" + id : "/api/quotes", id ? "PUT" : "POST", q); },
    async sendQuote(id) { return call(`/api/quotes/${id}/send`, "POST", {}); },
    async deleteQuote(id) { return call("/api/quotes/" + id, "DELETE"); },
    async listTeams() { return call("/api/teams"); },
    async saveTeam(id, t) { return call(id ? "/api/teams/" + id : "/api/teams", id ? "PUT" : "POST", t); },
    async deleteTeam(id) { return call("/api/teams/" + id, "DELETE"); },
    async teamSummary(id) { return call(`/api/teams/${id}/summary`); },
    async listTasks(orderId) { return call("/api/tasks" + (orderId ? "?order=" + orderId : "")); },
    async addTask(t) { return call("/api/tasks", "POST", t); },
    async updateTask(id, t) { return call("/api/tasks/" + id, "PATCH", t); },
    async deleteTask(id) { return call("/api/tasks/" + id, "DELETE"); },
    async members() { return call("/api/members"); },
    async commissions(from, to) { return call(`/api/commissions?from=${from}&to=${to}`); },
    async setRate(user_id, rate) { return call("/api/commissions", "PUT", { user_id, rate }); },
    async setRep(orderId, user_id) { return call(`/api/orders/${orderId}/rep`, "PUT", { user_id }); },
    async texting() { return call("/api/texting"); },
    async setTexting(on) { return call("/api/texting", "PUT", { on }); },
    async sendText(orderId, body) { return call(`/api/orders/${orderId}/text`, "POST", { body }); },
    async getReminders() { return call("/api/reminders"); },
    async saveReminders(cfg) { return call("/api/reminders", "PUT", cfg); },
    async payOrder(token) { return call(`/api/track/${token}/pay`, "POST", {}); },
    async getDomain() { return call("/api/domain"); },
    async setDomain(domain) { return call("/api/domain", "POST", { domain }); },
    async removeDomain() { return call("/api/domain", "DELETE"); },
    async inviteStaff(email) { return call("/api/staff", "POST", { email }); },
    async removeStaff(id) { return call("/api/staff/" + id, "DELETE"); },
    async getInvite(token) { return call("/api/invite/" + encodeURIComponent(token)); },
    async acceptInvite(token) { me = null; return call("/api/invite/" + encodeURIComponent(token) + "/accept", "POST", {}); },
    async createShop(id, shop) { const r = await call("/api/shop", "POST", pick(shop, EDITABLE)); me = null; return { data: r.shop, error: r.error || null }; },
    async updateShop(id, changes) { const r = await call("/api/shop", "PATCH", pick(changes, EDITABLE)); me = null; return { data: r.shop, error: r.error || null }; },
    async listProducts() { return call("/api/products"); },
    async saveProduct(id, p) { return call(id ? "/api/products/" + id : "/api/products", id ? "PATCH" : "POST", p); },
    async deleteProduct(id) { return call("/api/products/" + id, "DELETE"); },
    async listOrders() { return call("/api/orders"); },
    async getOrder(id) { return call("/api/orders/" + id); },
    async setOrderStatus(id, status) { return call("/api/orders/" + id, "PATCH", { status }); },
    async sendProof(id, body) { return call("/api/orders/" + id + "/proofs", "POST", body); },
    async setTracking(id, tracking, carrier) { return call("/api/orders/" + id, "PATCH", { tracking, carrier }); },
    async uploadCustomerArt(slug, data) { return call("/api/store/" + encodeURIComponent(slug) + "/upload", "POST", { data }); },
    async requestQuote(slug, body) { return call("/api/store/" + encodeURIComponent(slug) + "/quote-request", "POST", body); },
    async saveCart(slug, body) { return call("/api/store/" + encodeURIComponent(slug) + "/cart", "POST", body); },
    async getSavedCart(slug, token) { return call("/api/store/" + encodeURIComponent(slug) + "/cart/" + token); },
    async quote(slug, body) { return call("/api/store/" + encodeURIComponent(slug) + "/quote", "POST", body); },
    async getCheckout() { return call("/api/checkout"); },
    async saveCheckout(cfg) { return call("/api/checkout", "PUT", cfg); },
    async listCoupons() { return call("/api/coupons"); },
    async createCoupon(c) { return call("/api/coupons", "POST", c); },
    async setCoupon(id, active) { return call("/api/coupons/" + id, "PATCH", { active }); },
    async deleteCoupon(id) { return call("/api/coupons/" + id, "DELETE"); },
    async listCustomers() { return call("/api/customers"); },
    async getStore(slug, t) { return call("/api/store/" + encodeURIComponent(slug) + (t && t.team ? `?team=${encodeURIComponent(t.team)}&code=${encodeURIComponent(t.code || "")}` : "")); },
    async getLayout() { return call("/api/layout"); },
    async saveLayout(layout) { return call("/api/layout", "PUT", layout); },
    async publishLayout(layout) { return call("/api/layout/publish", "POST", layout); },
    async uploadImage(dataUrl) { return call("/api/files", "POST", { data: dataUrl }); },
    async deleteAccount(password) { const r = await call("/api/account", "DELETE", { password }); me = null; return r; },
    async placeOrder(slug, order) { return call("/api/store/" + encodeURIComponent(slug) + "/orders", "POST", order); },
    async suppliers() { return call("/api/suppliers"); },
    async connections() { return call("/api/connections"); },
    async connStart(p, shop) { return call("/api/connections/" + p + "/start", "POST", { shop }); },
    async connSave(p, settings) { return call("/api/connections/" + p, "PATCH", settings); },
    async connOff(p) { return call("/api/connections/" + p, "DELETE"); },
    async connSync(p) { return call("/api/connections/" + p + "/sync", "POST", {}); },
    async publishProduct(id, to, images) { return call("/api/products/" + id + "/publish", "POST", { to, images }); },
    async orderToQbo(id) { return call("/api/orders/" + id + "/quickbooks", "POST", {}); },
    async connectSS(account, key) { return call("/api/suppliers/ss", "POST", { account, key }); },
    async disconnectSS() { return call("/api/suppliers/ss", "DELETE"); },
    async searchSS(q) { return call("/api/suppliers/ss/search?q=" + encodeURIComponent(q)); },
    async styleSS(id) { return call("/api/suppliers/ss/style/" + id); },
    async payments() { return call("/api/payments"); },
    async billing() { return call("/api/billing"); },
    async billingCheckout(plan, interval) { return call("/api/billing/checkout", "POST", { plan, interval }); },
    async billingChange(plan, interval) { return call("/api/billing/change", "POST", { plan, interval }); },
    async billingPortal() { return call("/api/billing/portal", "POST", {}); },
    async billingConfirm(session) { return call("/api/billing/confirm?session=" + encodeURIComponent(session)); },
    async connectPayments() { return call("/api/payments/connect", "POST", {}); },
    async confirmPaid(slug, session) { return call("/api/store/" + encodeURIComponent(slug) + "/paid?session=" + encodeURIComponent(session)); },
    async subscribe(slug, email) { return call("/api/store/" + encodeURIComponent(slug) + "/subscribe", "POST", { email }); },
    async listSubscribers() { return call("/api/subscribers"); }
  };

  /* Decide once per page: live if the server answers, demo otherwise. */
  const Inka = { live: false, api: demo, PLANS, slugify, colorPicker, PALETTE, spec, colorOf, CATALOG, COLOR_NAMES, COLOR_HEX, TIERS, unitPrice, money, STATUSES, INK_BREAKS, inkExtra, unitWithInk };
  Inka.ready = (async () => {
    try {
      const r = await fetch("/api/health", { headers: { accept: "application/json" } });
      const d = r.ok ? await r.json() : null;
      if (d && d.ok) { Inka.live = true; Inka.api = real; }
    } catch (e) {}
  })();

  /* ---------- Page helpers ---------- */
  Inka.demoBanner = async function () {
    await Inka.ready;
    if (Inka.live) return;
    const b = document.createElement("div");
    b.className = "demo-bar";
    b.innerHTML = "<b>Demo mode.</b> The database isn’t connected yet, so accounts are saved only in this browser. See SETUP.md to go live.";
    document.body.prepend(b);
  };
  Inka.requireUser = async function () {
    await Inka.ready;
    const u = await Inka.api.user();
    if (!u) { location.replace("login.html"); return null; }
    return u;
  };
  Inka.redirectIfSignedIn = async function (to) {
    await Inka.ready;
    const u = await Inka.api.user();
    if (u) location.replace(to || "dashboard.html");
  };
  Inka.busy = function (btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label || "One moment…"; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  };
  Inka.showError = function (el, msg) { if (!el) return; el.textContent = msg || ""; el.hidden = !msg; };

  window.Inka = Inka;
})();
