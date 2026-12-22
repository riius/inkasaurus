/* Inkasaurus app: talks to the Cloudflare server code in _worker.js.
   If that server isn't there (a plain preview, or the database isn't connected yet),
   it falls back to demo mode, which saves accounts only in this browser. */
(function () {
  const PLANS = { starter: "Starter", growth: "Growth", pro: "Pro" };
  const EDITABLE = ["name", "kind", "look", "brand_color", "sections", "blanks"];

  const slugify = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "my-shop";
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, o[k]]));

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
    async createShop(id, shop) { const r = await call("/api/shop", "POST", pick(shop, EDITABLE)); me = null; return { data: r.shop, error: r.error || null }; },
    async updateShop(id, changes) { const r = await call("/api/shop", "PATCH", pick(changes, EDITABLE)); me = null; return { data: r.shop, error: r.error || null }; }
  };

  /* Decide once per page: live if the server answers, demo otherwise. */
  const Inka = { live: false, api: demo, PLANS, slugify };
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
