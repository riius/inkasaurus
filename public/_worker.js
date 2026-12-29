/*
  Inkasaurus server code for Cloudflare Pages (advanced mode).
  Handles /api/* with a D1 database bound as DB; everything else is the static site.

  Optional settings (Pages project > Settings > Variables and Secrets):
    RESEND_API_KEY  (secret)  lets password-reset emails send through Resend
    MAIL_FROM                 e.g. "Inkasaurus <hello@yourdomain.com>"
*/

const SESSION_DAYS = 30;
const TRIAL_DAYS = 14;
const PBKDF2_ITERATIONS = 100000;
const PLANS = ["starter", "growth", "pro"];
const LOOKS = ["clean", "bold", "team"];
const KINDS = ["print_shop", "brand"];
const SECTIONS = ["hero", "shop", "designer", "bulk", "about", "track"];
const BLANKS = ["#ffffff", "#1a1a1a", "#2f55c9"];
const COOKIE = "inka_session";

/* ---------- Product catalog (built-in blanks) ---------- */
const CATALOG = {
  "classic-tee": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white", "black", "royal", "charcoal"] },
  "long-sleeve": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white"] },
  "hoodie": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white", "heather"] },
  "tote": { sizes: ["One size"], colors: ["natural"] },
  "polo": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["navy"] },
  "quarter-zip": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["forest"] },
  "softshell": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["black"] },
  "oxford": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["lightblue"] },
  "cap": { sizes: ["One size"], colors: ["navy"] },
  "tumbler": { sizes: ["20 oz"], colors: ["navy"] }
};
const TIERS = [[144, 0.30], [48, 0.20], [12, 0.10], [1, 0]];
const unitPrice = (base, qty) => Math.round(base * (1 - (TIERS.find((t) => qty >= t[0]) || [1, 0])[1]));
// Extra charge per piece for each print color past the first, by quantity break (1+, 12+, 48+, 144+)
const INK_BREAKS = [1, 12, 48, 144];
function inkExtra(ink, qty) { if (!ink || !Array.isArray(ink.extra)) return 0; let k = 0; INK_BREAKS.forEach((b, i) => { if (qty >= b) k = i; }); return ink.extra[k] || 0; }
function parseInk(x) { try { const v = typeof x === "string" ? JSON.parse(x) : x; return v && v.max > 1 ? v : null; } catch { return null; } }
const ORDER_STATUSES = ["new", "proof_sent", "approved", "paid", "printing", "shipped", "canceled"];


/* ---------- helpers ---------- */
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
const now = () => Date.now();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}
const fail = (message, status = 400) => json({ error: message }, status);

async function hashPassword(password, saltHex) {
  const salt = saltHex || randomHex(16);
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: enc.encode(salt), iterations: PBKDF2_ITERATIONS }, key, 256);
  return { salt, hash: hex(bits) };
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
function readCookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([a-f0-9]{64})"));
  return m ? m[1] : null;
}
function sessionCookie(token, req, maxAge) {
  const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
async function readJson(req) {
  if (!(req.headers.get("content-type") || "").includes("application/json")) return null;
  try { const b = await req.json(); return b && typeof b === "object" ? b : null; } catch (e) { return null; }
}
const str = (v, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(e);
const slugify = (s) => (s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);

/* Simple rate limit stored in D1: max `limit` hits per `windowMin` minutes per key. */
async function limited(env, key, limit, windowMin) {
  const t = now(), start = t - windowMin * 60000;
  const row = await env.DB.prepare("SELECT count, window_start FROM attempts WHERE key = ?").bind(key).first();
  if (!row || row.window_start < start) {
    if (Math.random() < 0.05) await env.DB.prepare("DELETE FROM attempts WHERE window_start < ?").bind(t - 864e5).run();
    await env.DB.prepare("INSERT INTO attempts (key, count, window_start) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, window_start = excluded.window_start").bind(key, t).run();
    return false;
  }
  if (row.count >= limit) return true;
  await env.DB.prepare("UPDATE attempts SET count = count + 1 WHERE key = ?").bind(key).run();
  return false;
}

async function createSession(env, userId, req) {
  const token = randomHex(32);
  const exp = now() + SESSION_DAYS * 864e5;
  await env.DB.prepare("INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(await sha256(token), userId, exp, now()).run();
  return sessionCookie(token, req, SESSION_DAYS * 86400);
}
async function currentUser(env, req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  const row = await env.DB.prepare(
    "SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?"
  ).bind(await sha256(token)).first();
  if (!row || row.expires_at < now()) return null;
  return { id: row.id, email: row.email, name: row.name };
}

const publicUser = (u) => ({ id: u.id, email: u.email, user_metadata: { full_name: u.name } });
function publicShop(s) {
  if (!s) return null;
  return {
    name: s.name, slug: s.slug, kind: s.kind, look: s.look, brand_color: s.brand_color, domain: s.domain_status === "live" ? s.domain : null,
    sections: JSON.parse(s.sections), blanks: JSON.parse(s.blanks),
    contact_email: s.contact_email || null, policy: s.policy || null,
    plan: s.plan, status: s.status, trial_ends_at: new Date(s.trial_ends_at).toISOString(), created_at: new Date(s.created_at).toISOString()
  };
}
function cleanShop(b) {
  const out = {};
  if ("name" in b) { out.name = str(b.name, 60); if (out.name.length < 2) return { error: "Give your shop a name with at least 2 characters." }; out.slug = slugify(out.name); if (out.slug.length < 2) return { error: "Use some letters or numbers in your shop name." }; }
  if ("kind" in b) { if (!KINDS.includes(b.kind)) return { error: "Unknown shop type." }; out.kind = b.kind; }
  if ("look" in b) { if (!LOOKS.includes(b.look)) return { error: "Unknown look." }; out.look = b.look; }
  if ("brand_color" in b) { if (!/^#[0-9a-fA-F]{6}$/.test(b.brand_color || "")) return { error: "Unknown color." }; out.brand_color = b.brand_color.toLowerCase(); }
  if ("sections" in b) { if (!Array.isArray(b.sections) || b.sections.some((x) => !SECTIONS.includes(x))) return { error: "Unknown section." }; out.sections = JSON.stringify([...new Set(b.sections)]); }
  if ("contact_email" in b) { const e = str(b.contact_email, 120).toLowerCase(); if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e)) return { error: "Enter a contact email like orders@yourshop.com, or leave it empty." }; out.contact_email = e || null; }
  if ("policy" in b) { out.policy = str(b.policy, 2000) || null; }
  if ("blanks" in b) { if (!Array.isArray(b.blanks) || !b.blanks.length || b.blanks.some((x) => !BLANKS.includes(x))) return { error: "Pick at least one shirt color." }; out.blanks = JSON.stringify([...new Set(b.blanks)]); }
  return { data: out };
}


function publicProduct(p) {
  return { ink: parseInk(p.ink), ...(p.cost_cents !== undefined ? { cost_cents: p.cost_cents } : {}), id: p.id, name: p.name, description: p.description, blank: p.blank, colors: JSON.parse(p.colors), price_cents: p.price_cents, art_url: p.art_file_id ? "/api/files/" + p.art_file_id : null, active: p.active === undefined ? 1 : p.active, supplier: p.supplier ? JSON.parse(p.supplier) : null, designer: designerView(p.designer) };
}
function cleanProduct(b, isNew) {
  const name = str(b.name, 80), description = str(b.description, 600);
  if (name.length < 2) return { error: "Give the product a name." };
  let supplier = null, allowed;
  if (b.supplier) { const c = cleanSupplier(b.supplier); if (c.error) return c; supplier = c.data; allowed = supplier.colors.map((x) => x.name); b.blank = "supplier"; }
  else { if (!CATALOG[b.blank]) return { error: "Pick a blank from the catalog." }; allowed = CATALOG[b.blank].colors; }
  const colors = Array.isArray(b.colors) ? [...new Set(b.colors)].filter((c) => allowed.includes(c)) : [];
  if (!colors.length) return { error: "Pick at least one color." };
  const price = Math.round(Number(b.price_cents));
  if (!(price >= 100 && price <= 100000)) return { error: "Set a price between $1 and $1,000." };
  if (supplier) supplier.colors = supplier.colors.filter((c) => colors.includes(c.name));
  const designer = cleanDesigner(b.designer);
  let ink = null;
  if (b.ink && Number(b.ink.max) > 1) {
    const max = intIn(b.ink.max, 2, 8, 0), extra = INK_BREAKS.map((_, i) => intIn((b.ink.extra || [])[i], 0, 10000, -1));
    if (!max || extra.some((x) => x < 0)) return { error: "Set the extra charge per color for each quantity break." };
    ink = JSON.stringify({ max, extra });
  }
  const cost = b.cost_cents == null || b.cost_cents === "" ? 0 : intIn(b.cost_cents, 0, 100000, -1); if (cost < 0) return { error: "Set your cost per piece between $0 and $1,000." };
  return { data: { name, description, blank: b.blank, colors: JSON.stringify(colors), price_cents: price, supplier: supplier ? JSON.stringify(supplier) : null, designer: designer ? JSON.stringify(designer) : null, ink, cost_cents: cost } };
}
async function saveArt(env, shopId, dataUrl) {
  const m = typeof dataUrl === "string" && dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { error: "Artwork must be a PNG, JPG or WebP image." };
  if (m[2].length > 1600000) return { error: "That image is too large. Try one under about 1 MB." };
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO files (id, shop_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, shopId, m[1], m[2], now()).run();
  return { id };
}


/* ---------- secrets at rest (AES-GCM with APP_KEY) ---------- */
async function appKey(env) {
  if (!env.APP_KEY) return null;
  const raw = Uint8Array.from(atob(env.APP_KEY), (c) => c.charCodeAt(0));
  return crypto.subtle.importKey("raw", raw.slice(0, 32), "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = (u8) => btoa(String.fromCharCode(...u8));
const b64url = (u8) => b64(u8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function seal(env, text) {
  const k = await appKey(env); if (!k) throw new Error("no key");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, enc.encode(text)));
  return b64(iv) + "." + b64(ct);
}
async function unseal(env, sealed) {
  const k = await appKey(env); const [iv, ct] = sealed.split(".").map((x) => Uint8Array.from(atob(x), (c) => c.charCodeAt(0)));
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, k, ct));
}

/* ---------- S&S Activewear ---------- */
const SS_IMG = /^https:\/\/www\.ssactivewear\.com\/Images\/[A-Za-z0-9_\/.-]{3,200}$/;
const ssImage = (path) => { const u = path ? "https://www.ssactivewear.com/" + String(path).replace(/^\/+/, "") : ""; return SS_IMG.test(u) ? u : ""; };
async function ssFetch(env, account, key, pathAndQuery) {
  const base = env.SS_BASE || "https://api.ssactivewear.com";
  return fetch(base + pathAndQuery, { headers: { authorization: "Basic " + btoa(account + ":" + key), accept: "application/json" } });
}
async function ssCreds(env, shopId) {
  const row = await env.DB.prepare("SELECT account, key_enc FROM supplier_accounts WHERE shop_id = ? AND supplier = 'ss'").bind(shopId).first();
  if (!row) return null;
  return { account: row.account, key: await unseal(env, row.key_enc) };
}
const pick = (o, ...ks) => { for (const k of ks) if (o[k] !== undefined && o[k] !== null) return o[k]; return undefined; };

/* A supplier product keeps a small snapshot of the style: colors with their photo and sizes. */
function cleanSupplier(sup) {
  if (!sup || sup.src !== "ss") return { error: "Unknown supplier product." };
  const colors = (Array.isArray(sup.colors) ? sup.colors : []).slice(0, 40).map((c) => ({
    name: str(c && c.name, 60), hex: /^#[0-9a-f]{6}$/i.test((c && c.hex) || "") ? c.hex.toLowerCase() : "#dddddd",
    img: SS_IMG.test((c && c.img) || "") ? c.img : "", sizes: (Array.isArray(c && c.sizes) ? c.sizes : []).slice(0, 15).map((z) => str(z, 12)).filter(Boolean)
  })).filter((c) => c.name && c.sizes.length);
  if (!colors.length) return { error: "Pick at least one color." };
  return { data: { src: "ss", style_id: parseInt(sup.style_id, 10) || 0, brand: str(sup.brand, 60), style: str(sup.style, 60), title: str(sup.title, 120), colors } };
}
function specOf(prod) {
  const sup = prod.supplier ? JSON.parse(prod.supplier) : null;
  if (sup) return { colors: sup.colors.map((c) => c.name), sizesFor: (color) => (sup.colors.find((c) => c.name === color) || { sizes: [] }).sizes };
  const cat = CATALOG[prod.blank] || { sizes: [], colors: [] };
  return { colors: cat.colors, sizesFor: () => cat.sizes };
}

/* ---------- Stripe ---------- */
function formBody(obj, prefix, out) {
  out = out || [];
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (typeof x === "object" ? formBody(x, `${key}[${i}]`, out) : out.push(encodeURIComponent(`${key}[${i}]`) + "=" + encodeURIComponent(String(x)))));
    else if (typeof v === "object") formBody(v, key, out); else out.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(v)));
  }
  return out.join("&");
}
async function stripe(env, method, path, params, account) {
  const headers = { authorization: "Bearer " + env.STRIPE_SECRET_KEY };
  if (account) headers["stripe-account"] = account;
  let url = (env.STRIPE_BASE || "https://api.stripe.com") + path, body;
  if (params && method === "GET") url += "?" + formBody(params);
  else if (params) { body = formBody(params); headers["content-type"] = "application/x-www-form-urlencoded"; }
  const r = await fetch(url, { method, headers, body });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((data.error && data.error.message) || "Stripe error"); e.stripe = true; throw e; }
  return data;
}
/* Stripe's newer JSON API (used for connected accounts since late 2026). */
const STRIPE_V2 = "2026-12-16.endive";
async function stripeV2(env, method, path, body) {
  const r = await fetch((env.STRIPE_BASE || "https://api.stripe.com") + path, {
    method, headers: { authorization: "Bearer " + env.STRIPE_SECRET_KEY, "stripe-version": STRIPE_V2, "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error((data.error && data.error.message) || "Stripe error"); e.stripe = true; throw e; }
  return data;
}
async function cardStatus(env, acct) {
  const a = await stripeV2(env, "GET", "/v2/core/accounts/" + encodeURIComponent(acct) + "?include[0]=configuration.merchant&include[1]=requirements");
  const cap = (((a.configuration || {}).merchant || {}).capabilities || {}).card_payments || {};
  return { on: cap.status === "active", status: cap.status || "pending" };
}
async function verifyStripeSig(secret, payload, header) {
  const parts = Object.fromEntries((header || "").split(",").map((x) => x.split("=")).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v]));
  const sigs = (header || "").split(",").filter((x) => x.trim().startsWith("v1=")).map((x) => x.trim().slice(3));
  if (!parts.t || !sigs.length || Math.abs(Date.now() / 1000 - Number(parts.t)) > 600) return false;
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = hex(await crypto.subtle.sign("HMAC", k, enc.encode(parts.t + "." + payload)));
  return sigs.some((s) => safeEqual(s, mac));
}
// Record a finished card payment once (webhook and return page can both report it), then update what the order has paid
async function markPaid(env, sessionId, amount, orderId) {
  const o = await env.DB.prepare("SELECT id, shop_id, total_cents, payment FROM orders WHERE " + (orderId ? "id = ?" : "stripe_session = ?")).bind(orderId || sessionId).first();
  if (!o) return;
  const ins = await env.DB.prepare("INSERT OR IGNORE INTO payments (session_id, order_id, amount_cents, created_at) VALUES (?, ?, ?, ?)").bind(sessionId, o.id, Number.isFinite(amount) ? amount : o.total_cents, now()).run();
  if (!ins.meta.changes) return;
  const sum = (await env.DB.prepare("SELECT COALESCE(SUM(amount_cents),0) AS n FROM payments WHERE order_id = ?").bind(o.id).first()).n;
  const full = sum >= o.total_cents;
  await env.DB.prepare("UPDATE orders SET paid_cents = ?, payment = ?, paid_at = CASE WHEN ? THEN COALESCE(paid_at, ?) ELSE paid_at END, updated_at = ? WHERE id = ?").bind(sum, full ? "paid" : "deposit", full ? 1 : 0, now(), now(), o.id).run();
  if (full && o.payment !== "paid") await runAutomations(env, o.shop_id, o.id, "paid");
  if (full && o.payment !== "paid") { const q = await connRow(env, o.shop_id, "quickbooks").catch(() => null); if (q && q.settings.auto) await qboPushOrder(env, o.shop_id, o.id); }
}


/* ---------- plan billing (shops pay Inkasaurus) ---------- */
const PLAN_CENTS = { starter: 7900, growth: 14900, pro: 24900 };
const PLAN_NAMES = { starter: "Starter", growth: "Growth", pro: "Pro" };
async function planPrice(env, plan, interval) {
  const cents = interval === "year" ? PLAN_CENTS[plan] * 10 : PLAN_CENTS[plan];
  const key = `inka_${plan}_${interval}_${cents}`;
  const found = await stripe(env, "GET", "/v1/prices", { lookup_keys: [key], active: "true", limit: 1 });
  if (found.data && found.data[0]) return found.data[0].id;
  const p = await stripe(env, "POST", "/v1/prices", {
    currency: "usd", unit_amount: cents, recurring: { interval }, lookup_key: key,
    product_data: { name: `Inkasaurus ${PLAN_NAMES[plan]}`, tax_code: "txcd_10103001" }
  });
  return p.id;
}
function subStatus(raw) {
  if (raw === "active" || raw === "trialing") return "active";
  if (raw === "past_due" || raw === "unpaid" || raw === "incomplete") return "past_due";
  return "canceled";
}
async function syncSub(env, shopId, sub) {
  const item = (sub.items && sub.items.data && sub.items.data[0]) || {};
  const price = item.price || {};
  const lk = /^inka_(starter|growth|pro)_(month|year)(?:_\d+)?$/.exec(price.lookup_key || "");
  const plan = lk ? lk[1] : (sub.metadata && PLAN_NAMES[sub.metadata.plan] ? sub.metadata.plan : null);
  const interval = (price.recurring && price.recurring.interval) || (lk && lk[2]) || null;
  const end = item.current_period_end || sub.current_period_end || null;
  const status = subStatus(sub.status);
  await env.DB.prepare(`UPDATE shops SET stripe_sub = ?, stripe_customer = COALESCE(?, stripe_customer), sub_status = ?, status = ?, plan = COALESCE(?, plan),
      billing_interval = COALESCE(?, billing_interval), period_end = ?, cancel_at_end = ?, updated_at = ? WHERE id = ?`)
    .bind(status === "canceled" ? null : sub.id, typeof sub.customer === "string" ? sub.customer : (sub.customer && sub.customer.id) || null, sub.status, status, plan,
      interval, end ? end * 1000 : null, sub.cancel_at_period_end ? 1 : 0, now(), shopId).run();
}
/* A store stays open during its trial, while a plan is active, and through a short grace period if a card fails. */
const shopOpen = (shop) => shop.status === "active" || shop.status === "past_due" || Number(shop.trial_ends_at) > Date.now();
async function portalConfig(env) {
  const list = await stripe(env, "GET", "/v1/billing_portal/configurations", { is_default: "true", active: "true", limit: 1 });
  if (list.data && list.data[0]) return list.data[0].id;
  const c = await stripe(env, "POST", "/v1/billing_portal/configurations", {
    business_profile: { headline: "Manage your Inkasaurus plan" },
    features: { invoice_history: { enabled: true }, payment_method_update: { enabled: true }, customer_update: { enabled: true, allowed_updates: ["email", "address"] }, subscription_cancel: { enabled: true, mode: "at_period_end" } }
  });
  return c.id;
}


/* ---------- checkout: delivery, tax and coupons ---------- */
const intIn = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
function checkoutCfg(shop) {
  let c = {}; try { c = JSON.parse(shop.checkout || "{}") || {}; } catch (e) {}
  const ship = c.ship || {}, tax = c.tax || {};
  return {
    pickup: !!ship.pickup, pickup_note: str(ship.pickup_note, 200),
    flat: !!ship.flat, flat_cents: intIn(ship.flat_cents, 0, 100000, 0), free_over_cents: intIn(ship.free_over_cents, 0, 10000000, 0),
    tax_mode: tax.mode === "rate" ? "rate" : "none", tax_rate: Math.min(20, Math.max(0, Math.round(Number(tax.rate) * 1000) / 1000 || 0)), tax_label: str(tax.label, 40) || "Sales tax",
    deposit_pct: intIn((c.deposit || {}).pct, 0, 90, 0), deposit_over_cents: intIn((c.deposit || {}).over_cents, 0, 100000000, 0)
  };
}
function deliveryOptions(cfg) {
  const o = [];
  if (cfg.flat) o.push({ id: "ship", label: "Shipping", cents: cfg.flat_cents, free_over_cents: cfg.free_over_cents });
  if (cfg.pickup) o.push({ id: "pickup", label: "Local pickup", cents: 0, note: cfg.pickup_note });
  if (!o.length) o.push({ id: "arrange", label: "Delivery arranged with the shop", cents: 0 });
  return o;
}
function publicCheckout(cfg) { return { options: deliveryOptions(cfg), tax_mode: cfg.tax_mode, tax_rate: cfg.tax_rate, tax_label: cfg.tax_label, deposit_pct: cfg.deposit_pct, deposit_over_cents: cfg.deposit_over_cents }; }
// The deposit to charge now for an order of this total, or 0 to charge it all
const depositFor = (shop, cfg, total) => (growthOn(shop) && cfg.deposit_pct && total >= Math.max(cfg.deposit_over_cents, 100) ? Math.max(50, Math.round(total * cfg.deposit_pct / 100)) : 0);
async function buildItems(env, shop, list) {
  if (!Array.isArray(list) || !list.length || list.length > 20) return { error: "Add at least one item to your order." };
  const items = []; let subtotal = 0;
  for (const it of list) {
    const prod = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND shop_id = ? AND active = 1").bind(str(it && it.product_id, 36), shop.id).first();
    if (!prod) return { error: "One of those products is no longer available." };
    const colors = JSON.parse(prod.colors), spec = specOf(prod);
    if (!colors.includes(it.color)) return { error: "Pick a color that’s offered for " + prod.name + "." };
    const sizes = {}; let qty = 0;
    for (const sz of spec.sizesFor(it.color)) { const n = Math.max(0, Math.min(5000, parseInt((it.sizes || {})[sz], 10) || 0)); if (n) { sizes[sz] = n; qty += n; } }
    if (!qty) return { error: "Choose at least one size and quantity for " + prod.name + "." };
    const ink = growthOn(shop) ? parseInk(prod.ink) : null, inks = ink ? intIn(it.inks, 1, ink.max, 1) : null;
    const unit = unitPrice(prod.price_cents, qty) + (inks ? (inks - 1) * inkExtra(ink, qty) : 0);
    subtotal += unit * qty;
    items.push({ prod, color: it.color, sizes, qty, unit, inks, cost: prod.cost_cents || 0, design: it.design });
  }
  return { items, subtotal };
}
async function findCoupon(env, shopId, code, subtotal) {
  code = str(code, 40).toUpperCase().replace(/\s+/g, "");
  if (!code) return { discount: 0 };
  const c = await env.DB.prepare("SELECT * FROM coupons WHERE shop_id = ? AND code = ? AND active = 1").bind(shopId, code).first();
  if (!c) return { error: "That code isn’t valid." };
  if (c.ends_at && c.ends_at < Date.now()) return { error: "That code has expired." };
  if (c.max_uses !== null && c.max_uses !== undefined && c.uses >= c.max_uses) return { error: "That code has been used up." };
  if (subtotal < c.min_cents) return { error: `That code needs an order of ${usd(c.min_cents)} or more.` };
  const discount = Math.min(subtotal, c.kind === "percent" ? Math.round(subtotal * c.value / 100) : c.value);
  return { coupon: c, discount };
}
function priceOrder(cfg, subtotal, discount, methodId) {
  const opt = deliveryOptions(cfg).find((o) => o.id === methodId) || deliveryOptions(cfg)[0];
  const after = subtotal - discount;
  const shipping = opt.id === "ship" ? (cfg.free_over_cents && after >= cfg.free_over_cents ? 0 : cfg.flat_cents) : 0;
  const tax = cfg.tax_mode === "rate" ? Math.round(after * cfg.tax_rate / 100) : 0;
  return { method: opt.id, method_label: opt.label, subtotal, discount, shipping, tax, total: after + shipping + tax };
}
function cleanAddress(a) {
  a = a || {};
  const out = { line1: str(a.line1, 120), line2: str(a.line2, 120), city: str(a.city, 80), state: str(a.state, 40).toUpperCase(), zip: str(a.zip, 12) };
  if (!out.line1 || !out.city || !out.state || !/^\d{5}(-\d{4})?$/.test(out.zip)) return null;
  return out;
}
const addressText = (a) => a ? `${a.line1}${a.line2 ? ", " + a.line2 : ""}, ${a.city}, ${a.state} ${a.zip}` : "";
function totalsText(q, cfg) {
  return [`Subtotal: ${usd(q.subtotal)}`, q.discount ? `Discount${q.code ? " (" + q.code + ")" : ""}: -${usd(q.discount)}` : "", q.method === "ship" ? `Shipping: ${q.shipping ? usd(q.shipping) : "Free"}` : "", q.tax ? `${cfg.tax_label}: ${usd(q.tax)}` : "", `Total: ${usd(q.total)}`].filter(Boolean).join("\n");
}


/* ---------- online designer: print areas and saved designs ---------- */
const PRINT_AREAS = {
  full: { label: "Full front", x: 32, y: 26, w: 36, h: 44, in: 12 }, chest: { label: "Center chest", x: 36, y: 27, w: 28, h: 22, in: 10 },
  left: { label: "Left chest", x: 54, y: 26, w: 10, h: 10, in: 4 }, hoodie: { label: "Hoodie front", x: 35, y: 33, w: 30, h: 24, in: 11 },
  tote: { label: "Tote bag", x: 31, y: 46, w: 38, h: 36, in: 12 },
  polo: { label: "Left chest", x: 57, y: 30, w: 11, h: 10, in: 4 }, zip: { label: "Left chest", x: 57, y: 31, w: 11, h: 10, in: 4 },
  jacket: { label: "Chest", x: 31, y: 31, w: 12, h: 11, in: 4 }, oxford: { label: "Left chest", x: 57, y: 32, w: 11, h: 9, in: 3.5 },
  cap: { label: "Cap front", x: 36, y: 27, w: 24, h: 16, in: 4 }, tumbler: { label: "Tumbler front", x: 38, y: 38, w: 24, h: 30, in: 3 }
};
function cleanDesigner(d) {
  if (!d || !d.on) return null;
  const area = PRINT_AREAS[d.area] ? d.area : "full";
  return { on: true, area, inches: Math.min(20, Math.max(2, Math.round((Number(d.inches) || PRINT_AREAS[area].in) * 2) / 2)) };
}
function designerView(raw) {
  let d = null; try { d = raw ? JSON.parse(raw) : null; } catch (e) {}
  if (!d || !d.on) return null;
  const a = PRINT_AREAS[d.area] || PRINT_AREAS.full;
  return { on: true, area: d.area, inches: d.inches || a.in, box: { x: a.x, y: a.y, w: a.w, h: a.h } };
}
const num01 = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(1.5, Math.max(-0.5, Math.round(n * 10000) / 10000)) : 0; };
async function prepDesigns(env, shop, items) {
  const list = [];
  for (const x of items) {
    const d = x.design;
    if (!d) { list.push(null); continue; }
    const dv = designerView(x.prod.designer);
    if (!dv) return { error: x.prod.name + " can’t be customized." };
    if (typeof d !== "object" || !Array.isArray(d.layers) || !d.layers.length || d.layers.length > 6) return { error: "Your design for " + x.prod.name + " looks empty. Add artwork or text first." };
    const ids = [str(d.print, 36)];
    const layers = d.layers.map((l) => {
      const base = { x: num01(l.x), y: num01(l.y), w: num01(l.w), h: num01(l.h), r: Math.max(-180, Math.min(180, Math.round(Number(l.r) || 0))) };
      if (l.t === "img") { ids.push(str(l.file, 36)); return { t: "img", file: str(l.file, 36), px: Math.max(1, Math.min(20000, parseInt(l.px, 10) || 1)), ...base }; }
      return { t: "text", text: str(l.text, 60), font: /^[A-Za-z0-9 ]{2,40}$/.test(l.font || "") ? l.font : "Archivo", color: /^#[0-9a-f]{6}$/i.test(l.color || "") ? l.color : "#111111", weight: l.weight === 400 ? 400 : 800, ...base };
    }).filter((l) => l.t === "img" || l.text);
    if (!layers.length) return { error: "Your design for " + x.prod.name + " looks empty." };
    if (ids.some((id) => !/^[a-f0-9-]{36}$/.test(id))) return { error: "Please upload your artwork again." };
    const found = await env.DB.prepare(`SELECT COUNT(DISTINCT id) AS n FROM files WHERE shop_id = ? AND id IN (${ids.map(() => "?").join(",")})`).bind(shop.id, ...ids).first();
    if (found.n !== new Set(ids).size) return { error: "Please upload your artwork again." };
    list.push({ design: { area: dv.area, box: dv.box, inches: dv.inches, layers, print: ids[0] }, mockup: ids[0] });
  }
  return { list };
}
async function trackProofs(env, orderId) {
  const { results } = await env.DB.prepare("SELECT id, file_id, note, status, reply, created_at, answered_at FROM proofs WHERE order_id = ? ORDER BY created_at DESC").bind(orderId).all();
  return results.map((p) => ({ id: p.id, url: p.file_id ? "/api/files/" + p.file_id : null, note: p.note, status: p.status, reply: p.reply, created_at: p.created_at, answered_at: p.answered_at }));
}



/* ---------- staff: shop owners invite their team ---------- */
const PLAN_SEATS = { starter: 3, growth: 10, pro: 1000 }; // pro: unlimited
const INVITE_DAYS = 14;
async function shopForUser(env, u) {
  const own = await env.DB.prepare("SELECT * FROM shops WHERE owner_id = ?").bind(u.id).first();
  if (own) return { shop: own, role: "owner" };
  const m = await env.DB.prepare("SELECT s.* FROM shop_members m JOIN shops s ON s.id = m.shop_id WHERE m.user_id = ?").bind(u.id).first();
  return m ? { shop: m, role: "staff" } : { shop: null, role: null };
}
async function seatsUsed(env, shopId) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM shop_members WHERE shop_id = ? AND (user_id IS NOT NULL OR invited_at > ?)").bind(shopId, Date.now() - INVITE_DAYS * 864e5).first();
  return 1 + r.n;
}
const ownerOnly = () => fail("Only the shop owner can do this.", 403);


/* ---------- custom domains (Cloudflare for SaaS custom hostnames) ---------- */
const STORE_TARGET = "stores.inkasaurus.com";
let zoneIdCache = null;
async function cfApi(env, method, path, body) {
  const r = await fetch((env.CF_API_BASE || "https://api.cloudflare.com/client/v4") + path, { method, headers: { authorization: "Bearer " + env.CF_SAAS_TOKEN, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!d.success) { const er = (d.errors || [])[0] || {}; const e = new Error(er.message || "Cloudflare answered with an error."); e.cf = true; e.code = er.code; e.status = r.status; throw e; }
  return d.result;
}
async function zoneId(env) {
  if (env.CF_ZONE_ID) return env.CF_ZONE_ID;
  if (zoneIdCache) return zoneIdCache;
  const z = await cfApi(env, "GET", "/zones?name=" + MAIN_HOST);
  if (!z || !z[0]) throw new Error("The inkasaurus.com zone wasn’t found for this token.");
  return (zoneIdCache = z[0].id);
}
function cleanHostname(h) {
  h = String(h || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/?#].*$/, "").replace(/\.$/, "");
  if (!/^(?=.{4,200}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,24}$/.test(h)) return null;
  if (h === MAIN_HOST || h.endsWith("." + MAIN_HOST) || h.endsWith(".workers.dev")) return null;
  return h;
}
function hostnameState(ch) {
  const ssl = ch.ssl || {};
  const errors = [...(ch.verification_errors || []), ...(ssl.validation_errors || []).map((e) => e.message)].filter(Boolean).slice(0, 3);
  const status = ch.status === "active" && ssl.status === "active" ? "live" : ch.status === "active" ? "ssl" : "dns";
  return { status, errors };
}
function reminderCfg(shop) {
  let c = {}; try { c = JSON.parse(shop.reminders || "{}") || {}; } catch {}
  return { proofs: c.proofs !== false, proof_days: intIn(c.proof_days, 1, 14, 2), unpaid: c.unpaid !== false, unpaid_days: intIn(c.unpaid_days, 1, 14, 3), carts: c.carts !== false };
}
// Hourly job: one email to shoppers who left items in their cart (Pro shops that keep it on)
const CART_WAIT = 3 * 3600e3;
async function runCartEmails(env) {
  if (!env.RESEND_API_KEY) return { sent: 0 };
  const t = now();
  const { results } = await env.DB.prepare("SELECT c.*, s.name AS shop_name, s.slug, s.plan, s.status, s.trial_ends_at, s.reminders, s.contact_email, u.email AS owner_email FROM carts c JOIN shops s ON s.id = c.shop_id JOIN users u ON u.id = s.owner_id WHERE c.emailed_at IS NULL AND c.recovered = 0 AND c.updated_at < ? AND c.updated_at > ? LIMIT 200").bind(t - CART_WAIT, t - 3 * 864e5).all();
  let sent = 0;
  for (const c of results) {
    await env.DB.prepare("UPDATE carts SET emailed_at = ? WHERE id = ?").bind(t, c.id).run();
    const shop = { id: c.shop_id, name: c.shop_name, plan: c.plan, status: c.status, trial_ends_at: c.trial_ends_at, reminders: c.reminders };
    if (!proOn(shop) || !shopOpen(shop) || !reminderCfg(shop).carts) continue;
    if (await env.DB.prepare("SELECT 1 FROM mail_optout WHERE shop_id = ? AND email = ?").bind(c.shop_id, c.email).first()) continue;
    if (await env.DB.prepare("SELECT 1 FROM orders o JOIN customers k ON k.id = o.customer_id WHERE o.shop_id = ? AND k.email = ? AND o.created_at > ?").bind(c.shop_id, c.email, c.created_at - 600e3).first()) { await env.DB.prepare("UPDATE carts SET recovered = 1 WHERE id = ?").bind(c.id).run(); continue; }
    let items = []; try { items = JSON.parse(c.items); } catch {}
    const names = [...new Set(items.map((i) => i.name).filter(Boolean))].slice(0, 5);
    const link = `https://${MAIN_HOST}/s/${c.slug}${c.team ? "/" + c.team : ""}?cart=${c.token}`;
    if (await sendMail(env, { to: c.email, replyTo: c.contact_email || c.owner_email, fromName: shopSender(shop), subject: `You left something in your cart at ${c.shop_name}`,
      text: `Hi${c.name ? " " + c.name.split(" ")[0] : ""},\n\nYou were picking out ${names.length ? names.join(", ") : "a few things"} at ${c.shop_name} but didn’t finish your order. Your cart is saved:\n${link}\n\nQuestions about sizes or printing? Just reply to this email.\n\n${c.shop_name}\n\nDon’t want these reminders? ${`https://${MAIN_HOST}/api/unsub/${c.token}`}` })) sent++;
  }
  return { sent };
}
// Daily job: remind customers about proofs waiting and unpaid card orders (Pro shops). One reminder each.
async function runReminders(env) {
  if (!env.RESEND_API_KEY) return { sent: 0 };
  const t = now(), day = 864e5, origin = "https://" + MAIN_HOST;
  const { results: shops } = await env.DB.prepare("SELECT s.*, u.email AS owner_email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.plan = 'pro' OR (s.status != 'active' AND s.trial_ends_at > ?)").bind(t).all();
  let sent = 0;
  for (const shop of shops) {
    if (!proOn(shop) || !shopOpen(shop)) continue;
    const cfg = reminderCfg(shop), from = shopSender(shop);
    if (cfg.proofs) {
      const { results } = await env.DB.prepare("SELECT p.id, o.number, o.track_token, c.name, c.email FROM proofs p JOIN orders o ON o.id = p.order_id JOIN customers c ON c.id = o.customer_id WHERE p.shop_id = ? AND p.status = 'pending' AND p.reminded_at IS NULL AND p.created_at < ? AND p.created_at > ? AND o.status != 'canceled' LIMIT 50").bind(shop.id, t - cfg.proof_days * day, t - 30 * day).all();
      for (const r of results) {
        await env.DB.prepare("UPDATE proofs SET reminded_at = ? WHERE id = ?").bind(t, r.id).run();
        if (await sendMail(env, { to: r.email, replyTo: shop.contact_email || shop.owner_email, fromName: from, subject: `Reminder: your proof for order #${r.number} is waiting`,
          text: `Hi ${r.name.split(" ")[0]},\n\nJust a reminder: ${shop.name} sent you a proof for order #${r.number}, and it’s waiting for your OK. We can’t start printing until you approve it or ask for changes.\n\nSee the proof here:\n${origin}/track/${r.track_token}\n\nQuestions? Reply to this email.\n\n${shop.name}` })) sent++;
      }
    }
    if (cfg.unpaid && shop.payments_on && shop.stripe_account) {
      const { results } = await env.DB.prepare("SELECT o.id, o.number, o.total_cents, o.track_token, c.name, c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? AND o.payment = 'pending' AND o.status != 'canceled' AND o.reminded_at IS NULL AND o.created_at < ? AND o.created_at > ? LIMIT 50").bind(shop.id, t - cfg.unpaid_days * day, t - 30 * day).all();
      for (const r of results) {
        await env.DB.prepare("UPDATE orders SET reminded_at = ? WHERE id = ?").bind(t, r.id).run();
        if (await sendMail(env, { to: r.email, replyTo: shop.contact_email || shop.owner_email, fromName: from, subject: `Reminder: order #${r.number} is waiting for payment`,
          text: `Hi ${r.name.split(" ")[0]},\n\nYour order #${r.number} with ${shop.name} (${usd(r.total_cents)}) hasn’t been paid yet, so it’s on hold.\n\nYou can pay by card here:\n${origin}/track/${r.track_token}\n\nIf you’ve changed your mind or already paid another way, just reply to this email.\n\n${shop.name}` })) sent++;
      }
    }
  }
  return { sent };
}

/* ---------- automations (Pro): when something happens to an order, do these things ---------- */
const AUTO_TRIGGERS = ["placed", "paid", ...ORDER_STATUSES.map((x) => "status:" + x)];
function cleanAutomation(b, memberIds) {
  const name = str(b.name, 80); if (name.length < 2) return { error: "Give the automation a name, like New order checklist." };
  if (!AUTO_TRIGGERS.includes(b.trigger)) return { error: "Pick when it should run." };
  const acts = [];
  for (const a of (Array.isArray(b.actions) ? b.actions : []).slice(0, 10)) {
    if (!a || typeof a !== "object") continue;
    if (a.type === "tasks") {
      const tasks = (Array.isArray(a.tasks) ? a.tasks : []).slice(0, 15).map((t) => ({ title: str(t && t.title, 140), days: intIn(t && t.days, 0, 90, 0), assignee: t && memberIds.has(t.assignee) ? t.assignee : null })).filter((t) => t.title);
      if (!tasks.length) return { error: "Add at least one task, or remove the task step." };
      acts.push({ type: "tasks", tasks });
    } else if (a.type === "email_customer" || a.type === "email_team") {
      const subject = str(a.subject, 150), body = str(a.body, 3000);
      if (!subject || !body) return { error: "Every email step needs a subject and a message." };
      const to = a.type === "email_team" ? (memberIds.has(a.to) ? a.to : "owner") : undefined;
      acts.push({ type: a.type, subject, body, ...(to ? { to } : {}) });
    } else if (a.type === "print_date") {
      acts.push({ type: "print_date", days: intIn(a.days, 0, 90, 3) });
    }
  }
  if (!acts.length) return { error: "Add at least one step for it to do." };
  return { data: { name, trigger: b.trigger, actions: acts, active: b.active === false ? 0 : 1 } };
}
async function runAutomations(env, shopId, orderId, trigger) {
  try {
    const shop = await env.DB.prepare("SELECT s.*, u.email AS owner_email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.id = ?").bind(shopId).first();
    if (!shop || !proOn(shop)) return;
    const { results: rules } = await env.DB.prepare("SELECT * FROM automations WHERE shop_id = ? AND trigger = ? AND active = 1 ORDER BY created_at").bind(shopId, trigger).all();
    if (!rules.length) return;
    const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(orderId, shopId).first();
    if (!o) return;
    const { results: mem } = await env.DB.prepare("SELECT u.id, u.email FROM users u WHERE u.id = ? UNION SELECT u.id, u.email FROM shop_members m JOIN users u ON u.id = m.user_id WHERE m.shop_id = ?").bind(shop.owner_id, shopId).all();
    const vars = { customer: o.customer, first_name: o.customer.split(" ")[0], order: "#" + o.number, shop: shop.name, total: usd(o.total_cents), status: o.status.replace("_", " "), track_link: o.track_token ? `https://${MAIN_HOST}/track/${o.track_token}` : "" };
    const fill = (t) => String(t || "").replace(/\{(\w+)\}/g, (m0, k) => (k in vars ? vars[k] : m0));
    const t = now(), D = 864e5;
    for (const r of rules) {
      let acts = []; try { acts = JSON.parse(r.actions); } catch {}
      for (const a of acts) {
        if (a.type === "tasks") {
          await env.DB.batch(a.tasks.map((x) => env.DB.prepare("INSERT INTO tasks (id, shop_id, title, notes, due_at, assignee, order_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)")
            .bind(crypto.randomUUID(), shopId, fill(x.title).slice(0, 140), `Added by the automation “${r.name}”.`, x.days ? t + x.days * D : null, mem.some((m2) => m2.id === x.assignee) ? x.assignee : null, o.id, t)));
        } else if (a.type === "email_customer") {
          await sendMail(env, { to: o.email, replyTo: shop.contact_email || shop.owner_email, fromName: shopSender(shop), subject: fill(a.subject), text: fill(a.body) });
        } else if (a.type === "email_team") {
          const who = mem.find((m2) => m2.id === a.to) || { email: shop.owner_email };
          await sendMail(env, { to: who.email, subject: fill(a.subject), text: fill(a.body) + `\n\nOrder ${vars.order}: https://${MAIN_HOST}/dashboard?v=orders` });
        } else if (a.type === "print_date" && !o.print_date) {
          await env.DB.prepare("UPDATE orders SET print_date = ? WHERE id = ? AND print_date IS NULL").bind(new Date(t + a.days * D).toISOString().slice(0, 10), o.id).run();
        }
      }
      await env.DB.prepare("UPDATE automations SET runs = runs + 1 WHERE id = ?").bind(r.id).run();
    }
  } catch (e) { console.error("automations", e.message); }
}

/* ---------- team stores ---------- */
const teamOpen = (t) => !!t.active && !(t.closes_at && t.closes_at < Date.now());
function teamView(t, stats) {
  return { id: t.id, slug: t.slug, name: t.name, message: t.message, products: JSON.parse(t.products || "[]"), closes_at: t.closes_at, code: t.code || "", active: !!t.active, open: teamOpen(t),
    fund: t.fund_mode ? { mode: t.fund_mode, value: t.fund_value, goal: t.fund_goal || 0 } : null,
    aff: t.aff_rate ? { name: t.aff_name, email: t.aff_email, rate: t.aff_rate, link: `https://${MAIN_HOST}/a/${t.aff_token}` } : null, ...(stats || {}) };
}
// What an affiliate has earned from a store: their percent of product sales after discounts
async function teamEarned(env, t) {
  if (!t.aff_rate) return 0;
  const r = await env.DB.prepare("SELECT COALESCE(SUM(COALESCE(subtotal_cents, total_cents) - discount_cents),0) AS n FROM orders WHERE team_store_id = ? AND status != 'canceled'").bind(t.id).first();
  return Math.round(r.n * t.aff_rate / 100);
}
// Money raised for the group by a fundraiser store: a set amount per item, or a percent of product sales after discounts
async function teamRaised(env, t) {
  if (!t.fund_mode) return 0;
  const r = t.fund_mode === "item"
    ? await env.DB.prepare("SELECT COALESCE(SUM(i.qty),0) AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.team_store_id = ? AND o.status != 'canceled'").bind(t.id).first()
    : await env.DB.prepare("SELECT COALESCE(SUM(COALESCE(subtotal_cents, total_cents) - discount_cents),0) AS n FROM orders WHERE team_store_id = ? AND status != 'canceled'").bind(t.id).first();
  return Math.round(t.fund_mode === "item" ? r.n * t.fund_value : r.n * t.fund_value / 100);
}

/* ---------- customer texting (Twilio) ---------- */
const SMS_LIMIT = 500; // texts per shop per month
const smsReady = (env) => !!(env.TWILIO_SID && env.TWILIO_TOKEN && (env.TWILIO_FROM || env.TWILIO_MSID));
function normPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  if (d.length === 10 && /^[2-9]/.test(d)) return "+1" + d;
  if (d.length === 11 && d[0] === "1" && /^[2-9]/.test(d[1])) return "+" + d;
  return null;
}
async function sendText(env, shop, orderId, to, body) {
  if (!smsReady(env) || !to) return { error: "Texting isn’t set up yet." };
  const month = new Date().toISOString().slice(0, 7);
  const row = await env.DB.prepare("SELECT sms_month, sms_count FROM shops WHERE id = ?").bind(shop.id).first();
  const used = row && row.sms_month === month ? row.sms_count : 0;
  if (used >= SMS_LIMIT) return { error: `You’ve sent ${SMS_LIMIT} texts this month, the monthly limit. Texting resumes next month.` };
  const form = new URLSearchParams({ To: to, Body: body.slice(0, 640) });
  if (env.TWILIO_MSID) form.set("MessagingServiceSid", env.TWILIO_MSID); else form.set("From", env.TWILIO_FROM);
  let ok = false, status = "failed";
  try {
    const r = await fetch(`${env.TWILIO_BASE || "https://api.twilio.com"}/2010-04-01/Accounts/${env.TWILIO_SID}/Messages.json`, {
      method: "POST", headers: { authorization: "Basic " + btoa(env.TWILIO_SID + ":" + env.TWILIO_TOKEN), "content-type": "application/x-www-form-urlencoded" }, body: form });
    const d = await r.json().catch(() => ({}));
    ok = r.ok; status = ok ? (d.status || "sent") : "failed";
    if (!ok) console.error("twilio", r.status, d.message);
  } catch (e) { console.error("twilio", e.message); }
  await env.DB.batch([
    env.DB.prepare("INSERT INTO texts (id, shop_id, order_id, phone, direction, body, status, created_at) VALUES (?, ?, ?, ?, 'out', ?, ?, ?)").bind(crypto.randomUUID(), shop.id, orderId, to, body.slice(0, 640), status, now()),
    ...(ok ? [env.DB.prepare("UPDATE shops SET sms_count = CASE WHEN sms_month = ? THEN sms_count + 1 ELSE 1 END, sms_month = ? WHERE id = ?").bind(month, month, shop.id)] : [])
  ]);
  return ok ? { ok: true } : { error: "The text didn’t go through. Check the phone number and try again." };
}
// Automatic texts for an order, when the shop has texting on (Pro) and the customer opted in
async function textOrder(env, shopId, orderId, msg) {
  const r = await env.DB.prepare("SELECT o.sms_to, s.id, s.name, s.plan, s.status, s.trial_ends_at, s.texting FROM orders o JOIN shops s ON s.id = o.shop_id WHERE o.id = ? AND s.id = ?").bind(orderId, shopId).first();
  if (!r || !r.sms_to || !r.texting || !proOn(r) || !smsReady(env)) return;
  await sendText(env, r, orderId, r.sms_to, `${r.name}: ${msg}`);
}
async function twilioSigOk(env, req, params) {
  const sig = req.headers.get("x-twilio-signature") || "";
  if (!env.TWILIO_TOKEN || !sig) return false;
  const url = (env.TWILIO_HOOK_URL || req.url);
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join("");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.TWILIO_TOKEN), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data)));
  const mine = btoa(String.fromCharCode(...mac));
  if (mine.length !== sig.length) return false;
  let diff = 0; for (let i = 0; i < mine.length; i++) diff |= mine.charCodeAt(i) ^ sig.charCodeAt(i);
  return diff === 0;
}

/* ---------- quotes ---------- */
function quoteTotals(q) {
  const items = Array.isArray(q.items) ? q.items : JSON.parse(q.items || "[]");
  const subtotal = items.reduce((n, i) => n + i.qty * i.unit_cents, 0), discount = Math.min(q.discount_cents || 0, subtotal);
  const tax = Math.round((subtotal - discount) * (q.tax_rate || 0) / 100), total = subtotal - discount + (q.shipping_cents || 0) + tax;
  return { subtotal, discount, shipping: q.shipping_cents || 0, tax, total };
}
const quoteExpired = (q) => q.status === "sent" && q.expires_at && q.expires_at < Date.now();
function quoteView(q, full) {
  const v = { id: q.id, number: q.number, status: quoteExpired(q) ? "expired" : q.status, name: q.name, email: q.email, phone: q.phone, request: q.request, pieces: q.pieces, needed_by: q.needed_by,
    art_url: q.art_file_id ? "/api/files/" + q.art_file_id : null, items: JSON.parse(q.items || "[]"), discount_cents: q.discount_cents, shipping_cents: q.shipping_cents, tax_rate: q.tax_rate, note: q.note, reply: q.reply,
    expires_at: q.expires_at, order_id: q.order_id, sent_at: q.sent_at, answered_at: q.answered_at, created_at: q.created_at, updated_at: q.updated_at, totals: quoteTotals(q) };
  if (full) v.token = q.token;
  return v;
}
function cleanQuoteItems(list) {
  if (!Array.isArray(list)) return { error: "Add at least one line to the quote." };
  const out = [];
  for (const x of list.slice(0, 40)) {
    const name = str(x && x.name, 120); if (!name) return { error: "Every line needs a name." };
    const sizes = {}; let qty = 0;
    if (x.sizes && typeof x.sizes === "object") for (const [k, n] of Object.entries(x.sizes)) { const c = intIn(n, 0, 100000, 0); if (c && /^[A-Za-z0-9 ]{1,8}$/.test(k)) { sizes[k] = c; qty += c; } }
    if (!qty) qty = intIn(x.qty, 0, 100000, 0);
    if (!qty) return { error: `Set a quantity for “${name}”.` };
    const unit = intIn(x.unit_cents, 0, 10000000, -1); if (unit < 0) return { error: `Set a price for “${name}”.` };
    out.push({ product_id: typeof x.product_id === "string" ? x.product_id.slice(0, 40) : null, name, color: str(x.color, 40), sizes, qty, unit_cents: unit, note: str(x.note, 200) });
  }
  if (!out.length) return { error: "Add at least one line to the quote." };
  return { items: out };
}

// Pro features (also unlocked during the free trial)
const proOn = (shop) => shop.plan === "pro" || (shop.status !== "active" && Number(shop.trial_ends_at) > Date.now());
// Growth features (on Growth and Pro, and during the free trial)
const growthOn = (shop) => shop.plan === "growth" || proOn(shop);
const domainAllowed = (shop) => shop.plan === "growth" || shop.plan === "pro" || (shop.status !== "active" && Number(shop.trial_ends_at) > Date.now());


/* ---------- print partner network ---------- */
const PRINT_METHODS = { screen: "Screen print", embroidery: "Embroidery", dtf: "DTF", dtg: "DTG", vinyl: "Heat transfer vinyl", sublimation: "Sublimation" };
const JOB_OPEN = ["requested", "quoted", "accepted", "printing"];
function partnerProfile(shop) {
  let p = null; try { p = shop.partner ? JSON.parse(shop.partner) : null; } catch (e) {}
  return p && p.on ? p : null;
}
function cleanPartner(b) {
  const methods = (Array.isArray(b.methods) ? b.methods : []).filter((m) => PRINT_METHODS[m]).slice(0, 6);
  return { on: !!b.on, city: str(b.city, 60), state: str(b.state, 2).toUpperCase(), methods, turnaround: intIn(b.turnaround, 1, 60, 10), min_qty: intIn(b.min_qty, 1, 10000, 12), about: str(b.about, 400) };
}
function partnerCard(shop, p) {
  return { id: shop.id, name: shop.name, city: p.city, state: p.state, methods: p.methods.map((m) => PRINT_METHODS[m]), turnaround: p.turnaround, min_qty: p.min_qty, about: p.about };
}
async function jobView(env, j, side) {
  const o = await env.DB.prepare("SELECT o.number, o.ship_method, o.ship_address, o.notes, o.created_at, c.name AS customer FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?").bind(j.order_id).first();
  const { results } = await env.DB.prepare("SELECT product_name, blank, color, sizes, qty, image, design, mockup_file_id, art_file_id FROM order_items WHERE order_id = ?").bind(j.order_id).all();
  const other = await env.DB.prepare("SELECT s.name, u.email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.id = ?").bind(side === "partner" ? j.brand_shop_id : j.partner_shop_id).first();
  return {
    id: j.id, status: j.status, note: j.note, quote_cents: j.quote_cents, quote_note: j.quote_note, tracking_number: j.tracking_number, carrier: j.carrier, created_at: j.created_at, updated_at: j.updated_at,
    side, other: other ? { name: other.name, email: other.email } : null, order_number: o ? o.number : null,
    ship_to: side === "partner" && o && o.ship_method === "ship" && o.ship_address ? { name: o.customer, ...JSON.parse(o.ship_address) } : null,
    delivery: o ? o.ship_method || "arrange" : null, pieces: results.reduce((a, r) => a + r.qty, 0),
    items: results.map((r) => ({ name: r.product_name, blank: r.blank, color: r.color, sizes: JSON.parse(r.sizes), qty: r.qty, image: r.image,
      art_url: r.art_file_id ? "/api/files/" + r.art_file_id : null, print_url: r.mockup_file_id ? "/api/files/" + r.mockup_file_id : null, design: r.design ? JSON.parse(r.design) : null }))
  };
}

/* ---------- email (Resend) ---------- */
// Customer emails show the shop as sender: "Shop via Inkasaurus", or just "Shop" on Pro
function mailFrom(env, fromName) {
  const base = env.MAIL_FROM || "Inkasaurus <orders@inkasaurus.com>";
  if (!fromName) return base;
  const addr = (base.match(/<([^>]+)>/) || [null, base])[1];
  return `"${String(fromName).replace(/["<>\r\n]/g, "").slice(0, 80)}" <${addr}>`;
}
const shopSender = (shop) => (proOn(shop) ? shop.name : shop.name + " via Inkasaurus");
async function sendMail(env, { to, subject, text, replyTo, fromName }) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const r = await fetch((env.RESEND_BASE || "https://api.resend.com") + "/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: mailFrom(env, fromName), to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) })
    });
    if (!r.ok) { const t = await r.text().catch(() => ""); console.error("mail", r.status, t.slice(0, 300)); env.__mailErr = (() => { try { return JSON.parse(t).message; } catch { return "status " + r.status; } })(); }
    return r.ok;
  } catch (e) { console.error("mail", e); env.__mailErr = "could not reach the email service"; return false; }
}
const sendResetEmail = (env, to, link) => sendMail(env, { to, subject: "Reset your Inkasaurus password", text: `Someone asked to reset the password for your Inkasaurus account.\n\nChoose a new password here (the link works for 1 hour):\n${link}\n\nIf this wasn't you, you can ignore this email.` });
const usd = (c) => "$" + (c / 100).toFixed(2);
function itemLines(items) { return items.map((x) => `- ${x.name}, ${x.color}: ${Object.entries(x.sizes).map(([k, n]) => `${k} x${n}`).join(", ")} (${x.qty} pcs, ${usd(x.unit * x.qty)})`).join("\n"); }


/* ---------- connections: Shopify, Etsy and QuickBooks ----------
   Each shop can connect one account per service. Tokens are sealed with APP_KEY.
   Shopify and Etsy orders come into the production board; shipping goes back with tracking.
   Products can be published to Shopify (live or draft) and Etsy (always a draft listing).
   Paid orders can be recorded in QuickBooks as sales receipts, or invoices when a balance is open. */
const SHOPIFY_API = "2026-07";
const SHOPIFY_SCOPES = "read_orders,read_products,write_products,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders";
const ETSY_SCOPES = "shops_r listings_r listings_w transactions_r transactions_w";
const QBO_MINOR = 75;
const PROVIDERS = {
  shopify: { name: "Shopify", ready: (env) => !!(env.SHOPIFY_CLIENT_ID && env.SHOPIFY_CLIENT_SECRET && env.APP_KEY), plan: "growth" },
  etsy: { name: "Etsy", ready: (env) => !!(env.ETSY_KEYSTRING && env.ETSY_SHARED_SECRET && env.APP_KEY), plan: "growth" },
  quickbooks: { name: "QuickBooks", ready: (env) => !!(env.QBO_CLIENT_ID && env.QBO_CLIENT_SECRET && env.APP_KEY), plan: "starter" }
};
const CONN_DEFAULTS = { shopify: { import: true, fulfill: true, live: false }, etsy: { import: true, fulfill: true }, quickbooks: { auto: true, imports: false } };
const COLOR_LABEL = { white: "White", black: "Black", royal: "Royal blue", charcoal: "Charcoal", heather: "Heather grey", natural: "Natural", navy: "Navy", forest: "Forest green", lightblue: "Light blue" };
const SIZE_RX = /^(XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL|[2-6]X|YXS|YS|YM|YL|YXL|OS|One size|OSFA|\d{1,2}T|Youth (XS|S|M|L|XL)|Small|Medium|Large|X-Large)$/i;
const connBase = (env, url) => env.PUBLIC_ORIGIN || new URL(url).origin;
const connRedirect = (env, url, p) => `${connBase(env, url)}/api/connect/${p}/callback`;

class ConnError extends Error { constructor(msg, reconnect) { super(msg); this.reconnect = !!reconnect; } }

async function connRow(env, shopId, provider) {
  const r = await env.DB.prepare("SELECT * FROM connections WHERE shop_id = ? AND provider = ?").bind(shopId, provider).first();
  if (!r) return null;
  let tokens = {}; try { tokens = JSON.parse(await unseal(env, r.tokens)); } catch (e) { tokens = {}; }
  let settings = {}; try { settings = JSON.parse(r.settings || "{}"); } catch (e) { settings = {}; }
  return { ...r, tokens, settings: { ...CONN_DEFAULTS[provider], ...settings } };
}
async function connSaveTokens(env, c, tokens) {
  c.tokens = tokens;
  await env.DB.prepare("UPDATE connections SET tokens = ?, status = 'ok', updated_at = ? WHERE id = ?").bind(await seal(env, JSON.stringify(tokens)), now(), c.id).run();
}
async function connNote(env, c, err) {
  await env.DB.prepare("UPDATE connections SET status = ?, last_error = ?, updated_at = ? WHERE id = ?").bind(err && err.reconnect ? "reconnect" : err ? "error" : "ok", err ? String(err.message || err).slice(0, 300) : null, now(), c.id).run();
}
const qsBody = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString();

/* ---- Shopify ---- */
const shopifyBase = (env, domain) => env.SHOPIFY_HOST_OVERRIDE ? env.SHOPIFY_HOST_OVERRIDE.replace("{shop}", domain) : "https://" + domain;
const okShopDomain = (d) => /^[a-z0-9][a-z0-9-]{0,60}\.myshopify\.com$/.test(String(d || ""));
async function shopifyToken(env, c) {
  const t = c.tokens;
  if (t.access && (!t.expires || t.expires - now() > 120000)) return t.access;
  if (!t.refresh) throw new ConnError("Shopify needs you to connect again.", true);
  const r = await fetch(shopifyBase(env, c.account) + "/admin/oauth/access_token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: qsBody({ client_id: env.SHOPIFY_CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: t.refresh }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new ConnError("Shopify needs you to connect again.", true);
  await connSaveTokens(env, c, { access: d.access_token, refresh: d.refresh_token || t.refresh, expires: now() + (d.expires_in || 3600) * 1000, refreshed: now() });
  return d.access_token;
}
async function shopifyGql(env, c, query, variables) {
  const tok = await shopifyToken(env, c);
  const r = await fetch(`${shopifyBase(env, c.account)}/admin/api/${SHOPIFY_API}/graphql.json`, { method: "POST", headers: { "content-type": "application/json", "x-shopify-access-token": tok }, body: JSON.stringify({ query, variables: variables || {} }) });
  if (r.status === 401 || r.status === 403) throw new ConnError("Shopify needs you to connect again.", true);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.errors) throw new ConnError("Shopify said: " + ((d.errors && (d.errors[0] && d.errors[0].message || d.errors)) || r.status));
  return d.data;
}
async function shopifyHooks(env, c, url) {
  const uri = connBase(env, url) + "/api/hooks/shopify";
  for (const topic of ["ORDERS_PAID", "ORDERS_CANCELLED", "APP_UNINSTALLED"]) {
    try { await shopifyGql(env, c, `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { userErrors { message } } }`, { topic, sub: { uri, format: "JSON" } }); } catch (e) { console.error("shopify hook", topic, e.message); }
  }
}
const money = (v) => Math.round(parseFloat(v || 0) * 100) || 0;
/* Turns a Shopify order (webhook JSON or GraphQL node) into our import shape. */
function shopifyOrderIn(o) {
  const gql = !!o.legacyResourceId || (typeof o.id === "string" && o.id.startsWith("gid://"));
  if (gql) {
    const a = o.shippingAddress || {};
    return { id: String(o.legacyResourceId || o.id.split("/").pop()), ref: o.name, email: o.email || "", phone: o.phone || "", name: a.name || [o.customer && o.customer.firstName, o.customer && o.customer.lastName].filter(Boolean).join(" "), note: o.note || "",
      address: a.address1 ? { line1: a.address1, line2: a.address2 || "", city: a.city || "", state: a.provinceCode || "", zip: a.zip || "" } : null,
      total: money(o.totalPriceSet && o.totalPriceSet.shopMoney.amount), subtotal: money(o.subtotalPriceSet && o.subtotalPriceSet.shopMoney.amount), tax: money(o.totalTaxSet && o.totalTaxSet.shopMoney.amount), shipping: money(o.totalShippingPriceSet && o.totalShippingPriceSet.shopMoney.amount), discount: money(o.totalDiscountsSet && o.totalDiscountsSet.shopMoney.amount),
      items: ((o.lineItems && o.lineItems.nodes) || []).map((x) => ({ title: x.title, options: (x.variant && x.variant.selectedOptions || []).map((s) => s.value), qty: x.quantity, unit: money(x.originalUnitPriceSet && x.originalUnitPriceSet.shopMoney.amount), ext: x.product ? String(x.product.id).split("/").pop() : null, sku: x.sku || "" })) };
  }
  const a = o.shipping_address || {}, cu = o.customer || {};
  return { id: String(o.id), ref: o.name || "#" + o.order_number, email: o.email || o.contact_email || cu.email || "", phone: o.phone || cu.phone || a.phone || "", name: a.name || [cu.first_name, cu.last_name].filter(Boolean).join(" "), note: o.note || "",
    address: a.address1 ? { line1: a.address1, line2: a.address2 || "", city: a.city || "", state: a.province_code || "", zip: a.zip || "" } : null,
    total: money(o.total_price), subtotal: money(o.subtotal_price), tax: money(o.total_tax), discount: money(o.total_discounts),
    shipping: money(o.total_shipping_price_set && o.total_shipping_price_set.shop_money ? o.total_shipping_price_set.shop_money.amount : (o.shipping_lines || []).reduce((n, s) => n + parseFloat(s.price || 0), 0)),
    items: (o.line_items || []).map((x) => ({ title: x.title, options: String(x.variant_title || "").split(" / ").filter(Boolean), qty: x.quantity, unit: money(x.price), ext: x.product_id ? String(x.product_id) : null, sku: x.sku || "" })) };
}
const SHOPIFY_ORDER_FIELDS = `id legacyResourceId name email phone note displayFinancialStatus cancelledAt customer { firstName lastName }
  shippingAddress { name address1 address2 city provinceCode zip }
  totalPriceSet { shopMoney { amount } } subtotalPriceSet { shopMoney { amount } } totalTaxSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } }
  lineItems(first: 100) { nodes { title quantity sku product { id } variant { selectedOptions { name value } } originalUnitPriceSet { shopMoney { amount } } } }`;
async function shopifySync(env, c, days) {
  const since = new Date(now() - (days || 3) * 864e5).toISOString();
  const d = await shopifyGql(env, c, `query($q: String!) { orders(first: 50, sortKey: CREATED_AT, reverse: true, query: $q) { nodes { ${SHOPIFY_ORDER_FIELDS} } } }`, { q: `financial_status:paid created_at:>=${since}` });
  let added = 0;
  for (const o of (d.orders && d.orders.nodes) || []) if (!o.cancelledAt && (await importOrder(env, c, "shopify", shopifyOrderIn(o)))) added++;
  return added;
}
async function shopifyFulfill(env, c, o) {
  const d = await shopifyGql(env, c, `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 20) { nodes { id status } } } }`, { id: "gid://shopify/Order/" + o.source_id });
  const fos = ((d.order && d.order.fulfillmentOrders.nodes) || []).filter((f) => ["OPEN", "IN_PROGRESS", "SCHEDULED"].includes(f.status));
  if (!fos.length) return;
  const company = { usps: "USPS", ups: "UPS", fedex: "FedEx", dhl: "DHL Express" }[o.carrier] || undefined;
  const r = await shopifyGql(env, c, `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { id } userErrors { message } } }`,
    { f: { lineItemsByFulfillmentOrder: fos.map((f) => ({ fulfillmentOrderId: f.id })), notifyCustomer: true, ...(o.tracking_number ? { trackingInfo: { number: o.tracking_number, ...(company ? { company } : {}) } } : {}) } });
  const ue = r.fulfillmentCreate && r.fulfillmentCreate.userErrors; if (ue && ue.length) throw new ConnError("Shopify said: " + ue[0].message);
}
async function shopifyPublish(env, c, p, images) {
  const opts = productOptions(p);
  const variants = [];
  opts.colors.forEach((col) => opts.sizes.forEach((sz) => variants.push({ optionValues: [{ optionName: "Color", name: col }, { optionName: "Size", name: sz }], price: (p.price_cents / 100).toFixed(2), inventoryPolicy: "CONTINUE" })));
  const input = { title: p.name, descriptionHtml: String(p.description || "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch])).replace(/\n/g, "<br>"), status: c.settings.live ? "ACTIVE" : "DRAFT", productType: opts.type,
    productOptions: [{ name: "Color", values: opts.colors.map((n) => ({ name: n })) }, { name: "Size", values: opts.sizes.map((n) => ({ name: n })) }], variants: variants.slice(0, 100),
    files: images.slice(0, 10).map((u, i) => ({ originalSource: u, contentType: "IMAGE", alt: `${p.name} in ${opts.colors[i] || opts.colors[0]}` })) };
  const prev = await env.DB.prepare("SELECT external_id FROM listings WHERE product_id = ? AND provider = 'shopify'").bind(p.id).first();
  if (prev) input.id = "gid://shopify/Product/" + prev.external_id;
  const d = await shopifyGql(env, c, `mutation($input: ProductSetInput!) { productSet(synchronous: true, input: $input) { product { id handle onlineStoreUrl } userErrors { field message } } }`, { input });
  const ps = d.productSet || {}; if (ps.userErrors && ps.userErrors.length) throw new ConnError("Shopify said: " + ps.userErrors[0].message);
  const id = String(ps.product.id).split("/").pop();
  return { id, url: `https://admin.shopify.com/store/${c.account.replace(".myshopify.com", "")}/products/${id}` };
}

/* ---- Etsy ---- */
const etsyApi = (env) => env.ETSY_API_BASE || "https://api.etsy.com/v3";
async function etsyToken(env, c) {
  const t = c.tokens;
  if (t.access && t.expires - now() > 120000) return t.access;
  const r = await fetch(etsyApi(env) + "/public/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: qsBody({ grant_type: "refresh_token", client_id: env.ETSY_KEYSTRING, refresh_token: t.refresh }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new ConnError("Etsy needs you to connect again.", true);
  await connSaveTokens(env, c, { ...t, access: d.access_token, refresh: d.refresh_token || t.refresh, expires: now() + (d.expires_in || 3600) * 1000, refreshed: now() });
  return d.access_token;
}
async function etsyFetch(env, c, method, path, body, raw) {
  const tok = await etsyToken(env, c);
  const h = { "x-api-key": `${env.ETSY_KEYSTRING}:${env.ETSY_SHARED_SECRET}`, authorization: "Bearer " + tok, accept: "application/json" };
  let b; if (raw) b = raw; else if (body && method === "PUT") { h["content-type"] = "application/json"; b = JSON.stringify(body); } else if (body) { h["content-type"] = "application/x-www-form-urlencoded"; b = qsBody(body); }
  const r = await fetch(etsyApi(env) + "/application" + path, { method, headers: h, body: b });
  if (r.status === 401) throw new ConnError("Etsy needs you to connect again.", true);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new ConnError("Etsy said: " + (d.error || d.error_msg || r.status));
  return d;
}
function etsyOrderIn(x) {
  const m = (v) => v && v.divisor ? Math.round(v.amount * 100 / v.divisor) : 0;
  return { id: String(x.receipt_id), ref: "#" + x.receipt_id, email: x.buyer_email || "", phone: "", name: x.name || "", note: x.message_from_buyer || "",
    address: x.first_line ? { line1: x.first_line, line2: x.second_line || "", city: x.city || "", state: x.state || "", zip: x.zip || "" } : null,
    total: m(x.grandtotal), subtotal: m(x.subtotal), tax: m(x.total_tax_cost), shipping: m(x.total_shipping_cost), discount: m(x.discount_amt),
    items: (x.transactions || []).map((t) => ({ title: t.title, options: (t.variations || []).map((v) => v.formatted_value), qty: t.quantity, unit: m(t.price), ext: t.listing_id ? String(t.listing_id) : null, sku: t.sku || "" })) };
}
async function etsySync(env, c, days) {
  const since = Math.floor((now() - (days || 3) * 864e5) / 1000);
  const d = await etsyFetch(env, c, "GET", `/shops/${c.account}/receipts?was_paid=true&was_canceled=false&min_created=${since}&limit=100`);
  let added = 0;
  for (const x of d.results || []) if (await importOrder(env, c, "etsy", etsyOrderIn(x))) added++;
  return added;
}
async function etsyFulfill(env, c, o) {
  if (!o.tracking_number) throw new ConnError("Add a tracking number so Etsy can mark the order shipped.");
  const carrier = { usps: "usps", ups: "ups", fedex: "fedex", dhl: "dhl" }[o.carrier] || "other";
  await etsyFetch(env, c, "POST", `/shops/${c.account}/receipts/${o.source_id}/tracking`, { tracking_code: o.tracking_number, carrier_name: carrier, send_bcc: true });
}
function findTaxonomy(nodes, want) {
  const q = [...(nodes || [])];
  while (q.length) { const n = q.shift(); if (want.some((w) => String(n.name).toLowerCase() === w)) return n.id; q.push(...(n.children || [])); }
  return null;
}
async function etsyPublish(env, c, p, images) {
  const opts = productOptions(p), st = c.settings;
  if (!st.taxonomy) {
    const tx = await fetch(etsyApi(env) + "/application/seller-taxonomy/nodes", { headers: { "x-api-key": `${env.ETSY_KEYSTRING}:${env.ETSY_SHARED_SECRET}` } }).then((r) => r.json()).catch(() => ({}));
    st.taxonomy = { tee: findTaxonomy(tx.results, ["t-shirts"]), hood: findTaxonomy(tx.results, ["hoodies & sweatshirts", "hoodies"]), other: findTaxonomy(tx.results, ["clothing"]) };
  }
  const taxonomy_id = (/hood|zip|softshell|sweat/i.test(p.blank) ? st.taxonomy.hood : /tee|sleeve|polo|oxford/i.test(p.blank) ? st.taxonomy.tee : null) || st.taxonomy.other || st.taxonomy.tee;
  if (!taxonomy_id) throw new ConnError("Etsy didn’t send its list of categories. Try again in a minute.");
  if (!st.shipping_profile) {
    const sp = await etsyFetch(env, c, "GET", `/shops/${c.account}/shipping-profiles`);
    if (!sp.results || !sp.results.length) throw new ConnError("Create a shipping profile in Etsy first (Shop Manager, then Settings, then Delivery). Then try again.");
    st.shipping_profile = sp.results[0].shipping_profile_id;
  }
  if (!st.readiness) {
    const rs = await etsyFetch(env, c, "GET", `/shops/${c.account}/readiness-state-definitions`).catch(() => ({ results: [] }));
    const mto = (rs.results || []).find((x) => x.readiness_state === "made_to_order") || (rs.results || [])[0];
    st.readiness = mto ? mto.readiness_state_id : (await etsyFetch(env, c, "POST", `/shops/${c.account}/readiness-state-definitions`, { readiness_state: "made_to_order", min_processing_time: 3, max_processing_time: 7, processing_time_unit: "days" })).readiness_state_id;
  }
  await env.DB.prepare("UPDATE connections SET settings = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(st), now(), c.id).run();
  const prev = await env.DB.prepare("SELECT external_id FROM listings WHERE product_id = ? AND provider = 'etsy'").bind(p.id).first();
  let id = prev && prev.external_id;
  if (!id) {
    const l = await etsyFetch(env, c, "POST", `/shops/${c.account}/listings`, { quantity: 999, title: p.name.slice(0, 140), description: p.description || p.name, price: (p.price_cents / 100).toFixed(2), who_made: "i_did", when_made: "made_to_order", taxonomy_id, type: "physical", shipping_profile_id: st.shipping_profile, readiness_state_id: st.readiness, is_supply: false });
    id = String(l.listing_id);
    for (const [i, u] of images.slice(0, 10).entries()) {
      try { const img = await fetch(u); if (!img.ok) continue; const fd = new FormData(); fd.append("image", new File([await img.arrayBuffer()], `photo${i + 1}.webp`, { type: img.headers.get("content-type") || "image/webp" })); fd.append("rank", String(i + 1)); await etsyFetch(env, c, "POST", `/shops/${c.account}/listings/${id}/images`, null, fd); } catch (e) { console.error("etsy image", e.message); }
    }
  }
  const products = [];
  opts.colors.forEach((col) => opts.sizes.forEach((sz) => products.push({ sku: "", property_values: [{ property_id: 513, property_name: "Color", value_ids: [], values: [col] }, { property_id: 514, property_name: "Size", value_ids: [], values: [sz] }], offerings: [{ price: p.price_cents / 100, quantity: 999, is_enabled: true, readiness_state_id: st.readiness }] })));
  try { await etsyFetch(env, c, "PUT", `/listings/${id}/inventory`, { products: products.slice(0, 70), price_on_property: [], quantity_on_property: [], sku_on_property: [], readiness_state_on_property: [] }); } catch (e) { console.error("etsy inventory", e.message); }
  return { id, url: `https://www.etsy.com/your/shops/me/listing-editor/edit/${id}` };
}

/* ---- QuickBooks ---- */
const qboApi = (env) => env.QBO_API_BASE || (env.QBO_ENV === "sandbox" ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com");
const qboTokenUrl = (env) => env.QBO_TOKEN_URL || "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
const qboBasic = (env) => "Basic " + btoa(env.QBO_CLIENT_ID + ":" + env.QBO_CLIENT_SECRET);
async function qboToken(env, c, force) {
  const t = c.tokens;
  if (!force && t.access && t.expires - now() > 120000) return t.access;
  const r = await fetch(qboTokenUrl(env), { method: "POST", headers: { authorization: qboBasic(env), "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: qsBody({ grant_type: "refresh_token", refresh_token: t.refresh }) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.access_token) throw new ConnError("QuickBooks needs you to connect again.", true);
  await connSaveTokens(env, c, { ...t, access: d.access_token, refresh: d.refresh_token || t.refresh, expires: now() + (d.expires_in || 3600) * 1000, refreshed: now() });
  return d.access_token;
}
async function qbo(env, c, method, path, body) {
  const tok = await qboToken(env, c);
  const sep = path.includes("?") ? "&" : "?";
  const r = await fetch(`${qboApi(env)}/v3/company/${c.account}${path}${sep}minorversion=${QBO_MINOR}`, { method, headers: { authorization: "Bearer " + tok, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 401) throw new ConnError("QuickBooks needs you to connect again.", true);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d.Fault) { const f = (d.Fault && d.Fault.Error && d.Fault.Error[0]) || {}; const e = new ConnError("QuickBooks said: " + (f.Detail || f.Message || r.status)); e.code = f.code; throw e; }
  return d;
}
const qq = (s) => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
async function qboQuery(env, c, sql) { const d = await qbo(env, c, "GET", "/query?query=" + encodeURIComponent(sql)); return d.QueryResponse || {}; }
async function qboSetup(env, c) {
  const st = c.settings;
  if (st.items && st.items.sales) return st.items;
  const acct = await qboQuery(env, c, "select * from Account where AccountType = 'Income' MAXRESULTS 20");
  const accts = acct.Account || [];
  const inc = accts.find((a) => /sales/i.test(a.Name)) || accts[0];
  if (!inc) throw new ConnError("Add an income account in QuickBooks first, then try again.");
  const item = async (name, desc) => {
    const f = await qboQuery(env, c, `select * from Item where Name = '${qq(name)}'`);
    if (f.Item && f.Item[0]) return f.Item[0].Id;
    const d = await qbo(env, c, "POST", "/item", { Name: name, Type: "Service", Description: desc, IncomeAccountRef: { value: inc.Id } });
    return d.Item.Id;
  };
  st.items = { sales: await item("Inkasaurus sales", "Custom printing sold through Inkasaurus"), ship: await item("Inkasaurus shipping", "Shipping charged on Inkasaurus orders"), tax: await item("Inkasaurus sales tax collected", "Sales tax collected at checkout. Point this item at your sales tax liability account.") };
  await env.DB.prepare("UPDATE connections SET settings = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(st), now(), c.id).run();
  return st.items;
}
async function qboCustomer(env, c, cust) {
  if (cust.qbo_id) return cust.qbo_id;
  const real = cust.email && !/\.invalid$/.test(cust.email);
  const display = `${(cust.name || "Customer").slice(0, 60)}${real ? ` (${cust.email})` : ""}`.slice(0, 100);
  let id;
  try {
    const d = await qbo(env, c, "POST", "/customer", { DisplayName: display, ...(real ? { PrimaryEmailAddr: { Address: cust.email } } : {}), ...(cust.phone ? { PrimaryPhone: { FreeFormNumber: cust.phone } } : {}) });
    id = d.Customer.Id;
  } catch (e) {
    const f = await qboQuery(env, c, `select * from Customer where DisplayName = '${qq(display)}'`);
    if (!f.Customer || !f.Customer[0]) throw e;
    id = f.Customer[0].Id;
  }
  await env.DB.prepare("UPDATE customers SET qbo_id = ? WHERE id = ?").bind(id, cust.id).run();
  return id;
}
const d2 = (cents) => Math.round(cents) / 100;
async function qboPushOrder(env, shopId, orderId) {
  const c = await connRow(env, shopId, "quickbooks"); if (!c) return { error: "QuickBooks isn’t connected." };
  const o = await env.DB.prepare("SELECT o.*, c.id AS cid, c.name AS cname, c.email AS cemail, c.phone AS cphone, c.qbo_id AS cqbo FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(orderId, shopId).first();
  if (!o) return { error: "Order not found." };
  if (o.qbo_id) return { ok: true, id: o.qbo_id, already: true };
  try {
    const items = await qboSetup(env, c);
    const custId = await qboCustomer(env, c, { id: o.cid, name: o.cname, email: o.cemail, phone: o.cphone, qbo_id: o.cqbo });
    const { results } = await env.DB.prepare("SELECT product_name, color, sizes, qty, unit_cents FROM order_items WHERE order_id = ?").bind(o.id).all();
    const Line = results.map((r) => ({ DetailType: "SalesItemLineDetail", Amount: d2(r.qty * r.unit_cents), Description: `${r.product_name}, ${r.color}: ${Object.entries(JSON.parse(r.sizes || "{}")).map(([k, n]) => `${k} x${n}`).join(", ")}`.slice(0, 4000), SalesItemLineDetail: { ItemRef: { value: items.sales }, Qty: r.qty, UnitPrice: d2(r.unit_cents) } }));
    const lineSum = results.reduce((n, r) => n + r.qty * r.unit_cents, 0);
    const extra = (o.subtotal_cents ?? lineSum) - lineSum;
    if (extra > 0) Line.push({ DetailType: "SalesItemLineDetail", Amount: d2(extra), Description: "Other charges", SalesItemLineDetail: { ItemRef: { value: items.sales }, Qty: 1, UnitPrice: d2(extra) } });
    if (o.shipping_cents) Line.push({ DetailType: "SalesItemLineDetail", Amount: d2(o.shipping_cents), Description: "Shipping", SalesItemLineDetail: { ItemRef: { value: items.ship }, Qty: 1, UnitPrice: d2(o.shipping_cents) } });
    if (o.tax_cents) Line.push({ DetailType: "SalesItemLineDetail", Amount: d2(o.tax_cents), Description: "Sales tax collected", SalesItemLineDetail: { ItemRef: { value: items.tax }, Qty: 1, UnitPrice: d2(o.tax_cents) } });
    if (o.discount_cents || extra < 0) Line.push({ DetailType: "DiscountLineDetail", Amount: d2((o.discount_cents || 0) + Math.max(0, -extra)), Description: o.coupon_code ? "Discount " + o.coupon_code : "Discount", DiscountLineDetail: { PercentBased: false } });
    const base = { CustomerRef: { value: custId }, TxnDate: new Date(o.paid_at || o.created_at).toISOString().slice(0, 10), DocNumber: (o.source ? o.source.slice(0, 3).toUpperCase() : "INK") + "-" + o.number, PrivateNote: `Inkasaurus order #${o.number}${o.source_ref ? ` (${PROVIDERS[o.source] ? PROVIDERS[o.source].name : o.source} ${o.source_ref})` : ""}`, Line };
    let id;
    if (o.payment === "paid") id = "SR" + (await qbo(env, c, "POST", "/salesreceipt", base)).SalesReceipt.Id;
    else {
      const inv = (await qbo(env, c, "POST", "/invoice", base)).Invoice;
      id = "IN" + inv.Id;
      if (o.paid_cents > 0) await qbo(env, c, "POST", "/payment", { CustomerRef: { value: custId }, TotalAmt: d2(o.paid_cents), Line: [{ Amount: d2(o.paid_cents), LinkedTxn: [{ TxnId: inv.Id, TxnType: "Invoice" }] }] });
    }
    await env.DB.prepare("UPDATE orders SET qbo_id = ?, qbo_at = ?, qbo_error = NULL WHERE id = ?").bind(id, now(), o.id).run();
    await connNote(env, c, null);
    return { ok: true, id };
  } catch (e) {
    await env.DB.prepare("UPDATE orders SET qbo_error = ? WHERE id = ?").bind(String(e.message).slice(0, 300), o.id).run();
    if (e.reconnect) await connNote(env, c, e);
    return { error: e.message };
  }
}

/* ---- shared ---- */
function productOptions(p) {
  let sup = null; try { sup = p.supplier ? JSON.parse(p.supplier) : null; } catch (e) { sup = null; }
  const cat = CATALOG[p.blank] || {};
  let colors = []; try { colors = JSON.parse(p.colors || "[]"); } catch (e) { colors = []; }
  const names = (sup && sup.colors ? sup.colors.map((x) => x.name) : colors.map((k) => COLOR_LABEL[k] || String(k).replace(/\b\w/g, (m) => m.toUpperCase()))).filter(Boolean).slice(0, 10);
  const sizes = ((sup && sup.sizes) || cat.sizes || ["One size"]).slice(0, 10);
  return { colors: names.length ? names : ["Default"], sizes, type: p.blank === "classic-tee" ? "T-Shirt" : String(p.blank || "Apparel").replace(/-/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) };
}
/* Adds an order from Shopify or Etsy once. Returns true when it is new. */
async function importOrder(env, c, provider, x) {
  if (!x || !x.id || !(x.items || []).length) return false;
  const shopId = c.shop_id;
  if (await env.DB.prepare("SELECT 1 FROM orders WHERE shop_id = ? AND source = ? AND source_id = ?").bind(shopId, provider, x.id).first()) return false;
  const email = (x.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.email) ? x.email : `${provider}-${x.id}@orders.inkasaurus.invalid`).toLowerCase().slice(0, 254);
  const name = str(x.name || "", 120) || (provider === "etsy" ? "Etsy buyer" : "Shopify customer");
  const t = now();
  let cust = await env.DB.prepare("SELECT id FROM customers WHERE shop_id = ? AND email = ?").bind(shopId, email).first();
  if (!cust) { cust = { id: crypto.randomUUID() }; await env.DB.prepare("INSERT INTO customers (id, shop_id, name, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(cust.id, shopId, name, email, str(x.phone || "", 40), t).run(); }
  const { results: maps } = await env.DB.prepare("SELECT l.external_id, p.id, p.name, p.blank, p.art_file_id, p.cost_cents FROM listings l JOIN products p ON p.id = l.product_id WHERE l.shop_id = ? AND l.provider = ?").bind(shopId, provider).all();
  const groups = new Map();
  for (const it of x.items) {
    const opts = (it.options || []).map((v) => String(v).trim()).filter(Boolean);
    const size = opts.find((v) => SIZE_RX.test(v)) || "One size", color = opts.filter((v) => v !== size).join(" / ") || "As listed";
    const prod = maps.find((m) => m.external_id === it.ext);
    const key = (prod ? prod.id : it.title) + "|" + color;
    const g = groups.get(key) || { prod, title: prod ? prod.name : str(it.title, 120) || "Item", color: str(color, 60), sizes: {}, qty: 0, cents: 0 };
    const q = Math.max(1, Math.min(10000, parseInt(it.qty, 10) || 1));
    g.sizes[size] = (g.sizes[size] || 0) + q; g.qty += q; g.cents += q * (it.unit || 0);
    groups.set(key, g);
  }
  const items = [...groups.values()];
  const subtotal = items.reduce((n, g) => n + g.cents, 0);
  const total = x.total || subtotal + (x.shipping || 0) + (x.tax || 0) - (x.discount || 0);
  const label = PROVIDERS[provider].name;
  const orderId = crypto.randomUUID(), track = b64url(crypto.getRandomValues(new Uint8Array(18)));
  for (let i = 0; i < 3; i++) {
    const last = await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM orders WHERE shop_id = ?").bind(shopId).first();
    const number = last.n + 1;
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO orders (id, shop_id, number, customer_id, status, total_cents, notes, created_at, updated_at, subtotal_cents, discount_cents, shipping_cents, tax_cents, ship_method, ship_address, track_token, payment, paid_cents, paid_at, source, source_id, source_ref)
          VALUES (?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?, ?, ?)`).bind(orderId, shopId, number, cust.id, total, str(`${label} order ${x.ref || ""}${x.note ? "\n" + x.note : ""}`, 2000), t, t, subtotal, x.discount || 0, x.shipping || 0, x.tax || 0, x.address ? "ship" : "other", x.address ? JSON.stringify(x.address) : null, track, total, t, provider, x.id, str(x.ref || "", 40)),
        ...items.map((g) => env.DB.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, blank, color, sizes, qty, unit_cents, art_file_id, cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(crypto.randomUUID(), orderId, g.prod ? g.prod.id : null, g.title, g.prod ? g.prod.blank : "classic-tee", g.color, JSON.stringify(g.sizes), g.qty, Math.round(g.cents / g.qty), g.prod ? g.prod.art_file_id : null, g.prod ? g.prod.cost_cents || 0 : 0))
      ]);
      break;
    } catch (e) {
      if (await env.DB.prepare("SELECT 1 FROM orders WHERE shop_id = ? AND source = ? AND source_id = ?").bind(shopId, provider, x.id).first()) return false;
      if (i === 2) throw e;
    }
  }
  const q = await connRow(env, shopId, "quickbooks");
  if (q && q.settings.imports) await qboPushOrder(env, shopId, orderId);
  return true;
}
/* After an imported order is marked shipped here, tell Shopify or Etsy (they email the customer). */
async function fulfillOutside(env, shopId, orderId) {
  const o = await env.DB.prepare("SELECT id, source, source_id, tracking_number, carrier, ext_fulfilled FROM orders WHERE id = ? AND shop_id = ?").bind(orderId, shopId).first();
  if (!o || !o.source || o.ext_fulfilled) return;
  const c = await connRow(env, shopId, o.source); if (!c || !c.settings.fulfill) return;
  try {
    if (o.source === "shopify") await shopifyFulfill(env, c, o); else if (o.source === "etsy") await etsyFulfill(env, c, o);
    await env.DB.prepare("UPDATE orders SET ext_fulfilled = 1, ext_error = NULL WHERE id = ?").bind(o.id).run();
  } catch (e) {
    await env.DB.prepare("UPDATE orders SET ext_error = ? WHERE id = ?").bind(String(e.message).slice(0, 300), o.id).run();
    if (e.reconnect) await connNote(env, c, e);
  }
}
/* Hourly: keep tokens fresh, pick up any Etsy orders and any Shopify orders a webhook missed. */
async function runConnections(env) {
  if (!env.APP_KEY) return { synced: 0 };
  const { results } = await env.DB.prepare("SELECT shop_id, provider FROM connections WHERE status != 'reconnect' LIMIT 500").all();
  let synced = 0;
  for (const r of results) {
    const c = await connRow(env, r.shop_id, r.provider); if (!c || !PROVIDERS[r.provider].ready(env)) continue;
    try {
      if (r.provider === "etsy" && c.settings.import) synced += await etsySync(env, c, 2);
      else if (r.provider === "shopify" && c.settings.import) synced += await shopifySync(env, c, 2);
      else if (r.provider === "quickbooks" && now() - (c.tokens.refreshed || 0) > 20 * 864e5) await qboToken(env, c, true);
      if (r.provider !== "quickbooks" && now() - (c.tokens.refreshed || 0) > 20 * 864e5) { c.tokens.expires = 0; r.provider === "etsy" ? await etsyToken(env, c) : await shopifyToken(env, c); }
      await env.DB.prepare("UPDATE connections SET last_sync_at = ?, status = 'ok', last_error = NULL WHERE id = ?").bind(now(), c.id).run();
    } catch (e) { console.error("conn sync", r.provider, e.message); await connNote(env, c, e); }
  }
  return { synced };
}
async function shopifyHmacOk(env, body, header) {
  if (!header || !env.SHOPIFY_CLIENT_SECRET) return false;
  const k = await crypto.subtle.importKey("raw", enc.encode(env.SHOPIFY_CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return safeEqual(b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(body)))), header);
}
async function shopifyQueryOk(env, params) {
  const hmac = params.get("hmac"); if (!hmac) return false;
  const msg = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  const k = await crypto.subtle.importKey("raw", enc.encode(env.SHOPIFY_CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return safeEqual(hex(await crypto.subtle.sign("HMAC", k, enc.encode(msg))), hmac);
}
async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(verifier))));
  return { verifier, challenge };
}

/* ---------- store layouts (drag-and-drop builder) ---------- */
const BLOCK_TYPES = ["code", "announcement", "hero", "products", "featured", "imagetext", "text", "bulk", "countdown", "steps", "faq", "testimonials", "contact", "spacer", "video", "gallery", "social", "newsletter", "sizechart", "logos", "map", "features", "button", "marquee"];
function cleanValue(v, depth) {
  if (typeof v === "string") return v.slice(0, 2000);
  if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v) && depth < 3) return v.slice(0, 20).map((x) => cleanValue(x, depth + 1)).filter((x) => x !== null);
  if (v && typeof v === "object" && depth < 3) { const o = {}; for (const k of Object.keys(v).slice(0, 30)) if (/^[a-z_]{1,24}$/i.test(k)) o[k] = depth === 0 && ["html", "css", "js"].includes(k) && typeof v[k] === "string" ? v[k].slice(0, 20000) : cleanValue(v[k], depth + 1); return o; }
  return null;
}
function cleanLayout(b) {
  if (!b || !Array.isArray(b.blocks)) return { error: "Bad layout." };
  if (b.blocks.length > 40) return { error: "A page can have up to 40 blocks." };
  const blocks = [];
  for (const x of b.blocks) {
    if (!x || !BLOCK_TYPES.includes(x.type)) return { error: "Unknown block type." };
    blocks.push({ id: str(x.id, 40) || crypto.randomUUID(), type: x.type, hidden: !!x.hidden, props: cleanValue(x.props || {}, 0) || {} });
  }
  const theme = cleanValue(b.theme || {}, 1) || {};
  const out = JSON.stringify({ v: 1, theme, blocks });
  if (out.length > 120000) return { error: "This page is too large. Remove a few blocks." };
  return { json: out };
}
const parseLayout = (t) => { try { return t ? JSON.parse(t) : null; } catch (e) { return null; } };

/* ---------- routes ---------- */
async function api(req, env, path, ctx) {
  const later = (p) => (ctx && ctx.waitUntil ? ctx.waitUntil(p) : p);
  if (!env.DB) return fail("The database isn't connected yet. Add a D1 binding named DB, then redeploy.", 503);
  const method = req.method;

  if (method !== "GET") {
    const origin = req.headers.get("origin");
    if (origin && (origin === "null" || (() => { try { return new URL(origin).host !== new URL(req.url).host; } catch (e) { return true; } })())) return fail("Request blocked.", 403);
  }
  const ip = req.headers.get("cf-connecting-ip") || "local";

  if (path === "/api/health") return json({ ok: true, mode: "cloudflare", email: !!env.RESEND_API_KEY, suppliers: !!env.APP_KEY, payments: !!env.STRIPE_SECRET_KEY });

  if (path === "/api/me" && method === "GET") {
    const u = await currentUser(env, req);
    if (!u) return json({ user: null, shop: null });
    const sf = await shopForUser(env, u);
    return json({ user: publicUser(u), shop: publicShop(sf.shop), role: sf.role });
  }

  if (path === "/api/signup" && method === "POST") {
    if (await limited(env, "signup:" + ip, 10, 60)) return fail("Too many sign-ups from this network. Try again in an hour.", 429);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const name = str(b.name, 80), email = str(b.email, 254).toLowerCase(), password = typeof b.password === "string" ? b.password : "";
    const meta = { kind: KINDS.includes(b.kind) ? b.kind : "print_shop", plan: PLANS.includes(b.plan) ? b.plan : "starter" };
    if (!name) return fail("Please enter your name.");
    if (!emailOk(email)) return fail("Please enter a valid email address.");
    if (password.length < 8 || password.length > 200) return fail("Your password needs at least 8 characters.");
    const exists = await env.DB.prepare("SELECT 1 FROM users WHERE email = ?").bind(email).first();
    if (exists) return fail("An account with this email already exists. Try logging in.", 409);
    const id = crypto.randomUUID();
    const { salt, hash } = await hashPassword(password);
    await env.DB.prepare("INSERT INTO users (id, email, name, password_hash, password_salt, signup_kind, signup_plan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, email, name, hash, salt, meta.kind, meta.plan, now()).run();
    const cookie = await createSession(env, id, req);
    return json({ user: publicUser({ id, email, name }), session: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/login" && method === "POST") {
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const email = str(b.email, 254).toLowerCase(), password = typeof b.password === "string" ? b.password : "";
    if (await limited(env, "login:" + email, 8, 15) || await limited(env, "loginip:" + ip, 40, 15)) return fail("Too many tries. Wait 15 minutes and try again.", 429);
    const u = await env.DB.prepare("SELECT id, email, name, password_hash, password_salt FROM users WHERE email = ?").bind(email).first();
    const check = await hashPassword(password.slice(0, 200), u ? u.password_salt : "0".repeat(32));
    if (!u || !safeEqual(check.hash, u.password_hash)) return fail("That email and password don’t match an account.", 401);
    const cookie = await createSession(env, u.id, req);
    return json({ user: publicUser(u) }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/logout" && method === "POST") {
    const token = readCookie(req, COOKIE);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(await sha256(token)).run();
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", req, 0) });
  }

  if (path === "/api/password/forgot" && method === "POST") {
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const email = str(b.email, 254).toLowerCase();
    if (await limited(env, "forgot:" + ip, 5, 60)) return fail("Too many requests. Try again in an hour.", 429);
    const u = emailOk(email) && await env.DB.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    if (u) {
      const token = randomHex(32);
      await env.DB.prepare("INSERT INTO password_resets (token_hash, user_id, expires_at, used) VALUES (?, ?, ?, 0)").bind(await sha256(token), u.id, now() + 3600000).run();
      const link = new URL("/reset.html?token=" + token, req.url).toString();
      await sendResetEmail(env, email, link);
    }
    return json({ ok: true, email_configured: !!env.RESEND_API_KEY });
  }

  if (path === "/api/password/reset" && method === "POST") {
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const token = str(b.token, 64), password = typeof b.password === "string" ? b.password : "";
    if (password.length < 8 || password.length > 200) return fail("Your password needs at least 8 characters.");
    let userId = null;
    if (token) {
      const r = await env.DB.prepare("SELECT user_id, expires_at, used FROM password_resets WHERE token_hash = ?").bind(await sha256(token)).first();
      if (!r || r.used || r.expires_at < now()) return fail("This reset link has expired. Ask for a new one.", 400);
      userId = r.user_id;
      await env.DB.prepare("UPDATE password_resets SET used = 1 WHERE token_hash = ?").bind(await sha256(token)).run();
    } else {
      const u = await currentUser(env, req);
      if (!u) return fail("Please log in again.", 401);
      userId = u.id;
    }
    const { salt, hash } = await hashPassword(password);
    await env.DB.batch([
      env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?").bind(hash, salt, userId),
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId)
    ]);
    const cookie = await createSession(env, userId, req);
    return json({ ok: true }, 200, { "set-cookie": cookie });
  }

  if (path === "/api/shop" && (method === "POST" || method === "PATCH")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const c = cleanShop(b); if (c.error) return fail(c.error);
    const sf0 = await shopForUser(env, u);
    if (sf0.role === "staff") { if (method === "POST") return json({ shop: publicShop(sf0.shop) }); return ownerOnly(); }
    const existing = sf0.shop;

    if (method === "POST") {
      if (existing) return json({ shop: publicShop(existing) });
      if (!c.data.name) return fail("Give your shop a name with at least 2 characters.");
      const meta = await env.DB.prepare("SELECT signup_plan, signup_kind FROM users WHERE id = ?").bind(u.id).first();
      const d = { kind: meta.signup_kind || "print_shop", look: "clean", brand_color: "#e0216f", sections: JSON.stringify(["hero", "shop", "designer", "bulk"]), blanks: JSON.stringify(BLANKS), ...c.data };
      let slug = d.slug;
      for (let i = 0; i < 4; i++) {
        const taken = await env.DB.prepare("SELECT 1 FROM shops WHERE slug = ?").bind(slug).first();
        if (!taken) break;
        slug = d.slug.slice(0, 36) + "-" + Math.floor(100 + Math.random() * 900);
      }
      const t = now();
      await env.DB.prepare("INSERT INTO shops (id, owner_id, name, slug, kind, look, brand_color, sections, blanks, plan, status, trial_ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'trialing', ?, ?, ?)")
        .bind(crypto.randomUUID(), u.id, d.name, slug, d.kind, d.look, d.brand_color, d.sections, d.blanks, meta.signup_plan || "starter", t + TRIAL_DAYS * 864e5, t, t).run();
    } else {
      if (!existing) return fail("Set up your store first.", 404);
      const fields = Object.keys(c.data);
      if (fields.length) {
        if (c.data.slug && c.data.slug !== existing.slug) {
          const taken = await env.DB.prepare("SELECT 1 FROM shops WHERE slug = ? AND owner_id <> ?").bind(c.data.slug, u.id).first();
          if (taken) return fail("That shop name is already taken. Try a slightly different one.", 409);
        }
        const sets = fields.map((f) => `${f} = ?`).join(", ");
        await env.DB.prepare(`UPDATE shops SET ${sets}, updated_at = ? WHERE owner_id = ?`).bind(...fields.map((f) => c.data[f]), now(), u.id).run();
      }
    }
    const s = await env.DB.prepare("SELECT * FROM shops WHERE owner_id = ?").bind(u.id).first();
    return json({ shop: publicShop(s) });
  }


  /* ---------- public storefront ---------- */
  let m;
  if ((m = path.match(/^\/api\/files\/([a-f0-9-]{36})$/)) && method === "GET") {
    const f = await env.DB.prepare("SELECT mime, data FROM files WHERE id = ?").bind(m[1]).first();
    if (!f) return fail("Not found.", 404);
    const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
    return new Response(bin, { headers: { "content-type": f.mime, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
  }
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})$/)) && method === "GET") {
    const shop = await env.DB.prepare("SELECT * FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop) return fail("We couldn’t find that store.", 404);
    if (!shopOpen(shop)) return json({ paused: true, shop: { name: shop.name, slug: shop.slug, contact_email: shop.contact_email || null } });
    const sp = new URL(req.url).searchParams, tslug = str(sp.get("team"), 44);
    let team = null;
    if (tslug) {
      const t = await env.DB.prepare("SELECT * FROM team_stores WHERE shop_id = ? AND slug = ?").bind(shop.id, tslug).first();
      if (!t || !t.active || !proOn(shop)) return fail("That team store isn’t available. Check the link with whoever sent it.", 404);
      if (t.code && str(sp.get("code"), 40).toLowerCase() !== t.code.toLowerCase())
        return json({ shop: { name: shop.name, slug: shop.slug, brand_color: shop.brand_color, look: shop.look, white_label: proOn(shop) }, team: { name: t.name, slug: t.slug, locked: true } });
      team = t;
    }
    let { results } = await env.DB.prepare("SELECT id, name, description, blank, colors, price_cents, art_file_id, supplier, designer, ink FROM products WHERE shop_id = ? AND active = 1 ORDER BY created_at").bind(shop.id).all();
    if (!growthOn(shop)) results = results.map((r) => ({ ...r, ink: null }));
    if (team) { const ids = new Set(JSON.parse(team.products || "[]")); results = results.filter((r) => ids.has(r.id)); }
    const p = publicShop(shop);
    return json({ team: team ? { name: team.name, slug: team.slug, message: team.message, closes_at: team.closes_at, open: teamOpen(team), fund: team.fund_mode ? { mode: team.fund_mode, value: team.fund_value, goal: team.fund_goal || 0, raised: await teamRaised(env, team) } : null } : null, shop: { name: p.name, slug: p.slug, contact_email: p.contact_email, policy: p.policy, white_label: proOn(shop), texts: !!(shop.texting && proOn(shop) && smsReady(env)), cart_emails: proOn(shop) && reminderCfg(shop).carts, look: p.look, brand_color: p.brand_color, sections: p.sections, kind: p.kind, cards: !!(shop.payments_on && shop.stripe_account && env.STRIPE_SECRET_KEY), checkout: publicCheckout(checkoutCfg(shop)),
        coupons: !!(await env.DB.prepare("SELECT 1 FROM coupons WHERE shop_id = ? AND active = 1 LIMIT 1").bind(shop.id).first()) }, layout: parseLayout(shop.layout), products: results.map(publicProduct), tiers: TIERS });
  }
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/subscribe$/)) && method === "POST") {
    if (await limited(env, "sub:" + ip, 20, 60)) return fail("Too many sign-ups from this network. Try again later.", 429);
    const shop = await env.DB.prepare("SELECT id FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop) return fail("We couldn’t find that store.", 404);
    const b = await readJson(req); const email = str(b && b.email, 254).toLowerCase();
    if (!emailOk(email)) return fail("Please enter a valid email address.");
    await env.DB.prepare("INSERT OR IGNORE INTO subscribers (shop_id, email, created_at) VALUES (?, ?, ?)").bind(shop.id, email, now()).run();
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/quote$/)) && method === "POST") {
    if (await limited(env, "quote:" + ip, 300, 60)) return fail("Too many requests. Wait a minute.", 429);
    const shop = await env.DB.prepare("SELECT id, plan, checkout, status, trial_ends_at, payments_on, stripe_account FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop || !shopOpen(shop)) return fail("We couldn’t find that store.", 404);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const built = await buildItems(env, shop, b.items); if (built.error) return fail(built.error);
    const cp = await findCoupon(env, shop.id, b.coupon, built.subtotal);
    const cfg = checkoutCfg(shop), q = priceOrder(cfg, built.subtotal, cp.error ? 0 : cp.discount, str(b.method, 20));
    const dep = shop.payments_on && shop.stripe_account && env.STRIPE_SECRET_KEY ? depositFor(shop, cfg, q.total) : 0;
    return json({ quote: { ...q, deposit: dep, code: cp.coupon ? cp.coupon.code : null, coupon_error: cp.error || null } });
  }

  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/orders$/)) && method === "POST") {
    if (await limited(env, "order:" + ip, 20, 60)) return fail("Too many orders from this network. Try again in an hour.", 429);
    const shop = await env.DB.prepare("SELECT s.id, s.name, s.slug, s.plan, s.texting, s.stripe_account, s.payments_on, s.status, s.trial_ends_at, s.checkout, u.email AS owner_email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.slug = ?").bind(m[1]).first();
    if (!shop) return fail("We couldn’t find that store.", 404);
    if (!shopOpen(shop)) return fail("This store isn’t taking orders right now.", 403);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const name = str(b.name, 80), email = str(b.email, 254).toLowerCase(), phone = str(b.phone, 40), notes = str(b.notes, 1000);
    if (!name) return fail("Please enter your name.");
    if (!emailOk(email)) return fail("Please enter a valid email address.");
    let team = null;
    if (b.team) {
      team = await env.DB.prepare("SELECT * FROM team_stores WHERE shop_id = ? AND slug = ?").bind(shop.id, str(b.team, 44)).first();
      if (!team || !proOn(shop)) return fail("That team store isn’t available.", 404);
      if (team.code && str(b.code, 40).toLowerCase() !== team.code.toLowerCase()) return fail("Enter the store’s access code.", 403);
      if (!teamOpen(team)) return fail("This team store is closed, so it isn’t taking orders.", 403);
      const ids = new Set(JSON.parse(team.products || "[]"));
      if ((b.items || []).some((x) => !ids.has(x && x.product_id))) return fail("Something in your cart isn’t part of this team store.");
    }
    let smsTo = null;
    if (b.sms) {
      smsTo = normPhone(phone);
      if (!smsTo) return fail("Enter a 10-digit US mobile number to get text updates.");
    }
    const built = await buildItems(env, shop, b.items); if (built.error) return fail(built.error);
    const { items, subtotal } = built;
    const cp = await findCoupon(env, shop.id, b.coupon, subtotal);
    if (cp.error) return fail(cp.error);
    const cfg = checkoutCfg(shop), q = priceOrder(cfg, subtotal, cp.discount, str(b.method, 20));
    let address = null;
    if (q.method === "ship") { address = cleanAddress(b.address); if (!address) return fail("Enter your full shipping address, including a 5-digit ZIP code."); }
    const designs = await prepDesigns(env, shop, items); if (designs.error) return fail(designs.error);
    const t = now();
    let cust = await env.DB.prepare("SELECT id FROM customers WHERE shop_id = ? AND email = ?").bind(shop.id, email).first();
    if (!cust) { cust = { id: crypto.randomUUID() }; await env.DB.prepare("INSERT INTO customers (id, shop_id, name, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(cust.id, shop.id, name, email, phone, t).run(); }
    else await env.DB.prepare("UPDATE customers SET name = ?, phone = CASE WHEN ? = '' THEN phone ELSE ? END WHERE id = ?").bind(name, phone, phone, cust.id).run();
    if (cp.coupon) {
      const used = await env.DB.prepare("UPDATE coupons SET uses = uses + 1 WHERE id = ? AND (max_uses IS NULL OR uses < max_uses)").bind(cp.coupon.id).run();
      if (!used.meta || !used.meta.changes) return fail("That code has been used up.");
    }
    const orderId = crypto.randomUUID(), track = b64url(crypto.getRandomValues(new Uint8Array(18)));
    let number = 1001;
    for (let i = 0; i < 3; i++) {
      const last = await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM orders WHERE shop_id = ?").bind(shop.id).first();
      number = last.n + 1;
      try {
        await env.DB.batch([
          env.DB.prepare(`INSERT INTO orders (id, shop_id, number, customer_id, status, total_cents, notes, created_at, updated_at, subtotal_cents, discount_cents, shipping_cents, tax_cents, coupon_code, ship_method, ship_address, track_token)
            VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(orderId, shop.id, number, cust.id, q.total, notes, t, t, q.subtotal, q.discount, q.shipping, q.tax, cp.coupon ? cp.coupon.code : null, q.method, address ? JSON.stringify(address) : null, track),
          ...items.map((x, k) => env.DB.prepare("INSERT INTO order_items (inks, cost_cents, id, order_id, product_id, product_name, blank, color, sizes, qty, unit_cents, art_file_id, image, design, mockup_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(x.inks, x.cost, crypto.randomUUID(), orderId, x.prod.id, x.prod.name, x.prod.blank, x.color, JSON.stringify(x.sizes), x.qty, x.unit, x.prod.art_file_id,
              x.prod.supplier ? ((JSON.parse(x.prod.supplier).colors.find((c) => c.name === x.color) || {}).img || null) : null, designs.list[k] ? JSON.stringify(designs.list[k].design) : null, designs.list[k] ? designs.list[k].mockup : null))
        ]);
        break;
      } catch (e) { if (i === 2) throw e; }
    }
    const textsOn = !!(smsTo && shop.texting && proOn(shop) && smsReady(env));
    if (team || textsOn) await env.DB.prepare("UPDATE orders SET team_store_id = ?, sms_to = ? WHERE id = ?").bind(team ? team.id : null, textsOn ? smsTo : null, orderId).run();
    const origin = new URL(req.url).origin, trackUrl = `${origin}/track/${track}`;
    let checkout_url = null, payment_note = null;
    const deposit = depositFor(shop, cfg, q.total);
    if (shop.payments_on && shop.stripe_account && env.STRIPE_SECRET_KEY) {
      try {
        if (deposit) {
          await env.DB.prepare("UPDATE orders SET deposit_cents = ? WHERE id = ?").bind(deposit, orderId).run();
          const sess = await stripe(env, "POST", "/v1/checkout/sessions", {
            mode: "payment", customer_email: email, client_reference_id: orderId, metadata: { order_id: orderId, shop_id: shop.id, kind: "deposit" },
            line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: deposit, product_data: { name: `Deposit for order #${number} (${cfg.deposit_pct}% of ${usd(q.total)})`, description: `The balance of ${usd(q.total - deposit)} is paid later.` } } }],
            success_url: `${origin}/s/${shop.slug}${team ? "/" + team.slug : ""}?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/s/${shop.slug}${team ? "/" + team.slug : ""}?unpaid=${number}`
          }, shop.stripe_account);
          await env.DB.prepare("UPDATE orders SET payment = 'pending', stripe_session = ? WHERE id = ?").bind(sess.id, orderId).run();
          checkout_url = sess.url;
          throw "done";
        }
        const line_items = items.map((x) => ({ quantity: x.qty, price_data: { currency: "usd", unit_amount: x.unit, product_data: { name: `${x.prod.name} (${x.color})${x.inks ? `, ${x.inks} print color${x.inks > 1 ? "s" : ""}` : ""}`, description: Object.entries(x.sizes).map(([k, n]) => `${k} x${n}`).join(", ") } } }));
        if (q.shipping) line_items.push({ quantity: 1, price_data: { currency: "usd", unit_amount: q.shipping, product_data: { name: "Shipping" } } });
        if (q.tax) line_items.push({ quantity: 1, price_data: { currency: "usd", unit_amount: q.tax, product_data: { name: `${cfg.tax_label} (${cfg.tax_rate}%)` } } });
        let discounts;
        if (q.discount) { const sc = await stripe(env, "POST", "/v1/coupons", { amount_off: q.discount, currency: "usd", duration: "once", name: cp.coupon.code, max_redemptions: 1 }, shop.stripe_account); discounts = [{ coupon: sc.id }]; }
        const sess = await stripe(env, "POST", "/v1/checkout/sessions", {
          mode: "payment", customer_email: email, client_reference_id: orderId, metadata: { order_id: orderId, shop_id: shop.id }, line_items, ...(discounts ? { discounts } : {}),
          success_url: `${origin}/s/${shop.slug}${team ? "/" + team.slug : ""}?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/s/${shop.slug}${team ? "/" + team.slug : ""}?unpaid=${number}`
        }, shop.stripe_account);
        await env.DB.prepare("UPDATE orders SET payment = 'pending', stripe_session = ? WHERE id = ?").bind(sess.id, orderId).run();
        checkout_url = sess.url;
      } catch (e) { if (e !== "done") { console.error("checkout", e.message); payment_note = "Card payment isn’t available right now, so the shop will send you an invoice instead."; } }
    }
    const qq = { ...q, code: cp.coupon ? cp.coupon.code : null };
    const lines = itemLines(items.map((x) => ({ name: x.prod.name + (x.inks ? ` (${x.inks} print color${x.inks > 1 ? "s" : ""})` : ""), color: x.color, sizes: x.sizes, qty: x.qty, unit: x.unit })));
    const delivery = q.method === "ship" ? `Ship to: ${addressText(address)}` : q.method === "pickup" ? `Local pickup${cfg.pickup_note ? ": " + cfg.pickup_note : ""}` : "Delivery: arranged with the shop";
    later(Promise.all([
      sendMail(env, { to: shop.owner_email, replyTo: email, subject: `New order #${number} from ${name} (${usd(q.total)})`,
        text: `You have a new order on ${shop.name}.\n\nOrder #${number}\nCustomer: ${name} <${email}>${phone ? "\nPhone: " + phone : ""}\n${delivery}\n\n${lines}\n\n${totalsText(qq, cfg)}${notes ? "\n\nNotes from the customer:\n" + notes : ""}\n\nOpen it in your dashboard: ${origin}/dashboard` }),
      sendMail(env, { to: email, replyTo: shop.owner_email, fromName: shopSender(shop), subject: `We got your order #${number} from ${shop.name}`,
        text: `Hi ${name},\n\nThanks for your order with ${shop.name}. Here's what you sent:\n\n${lines}\n\n${totalsText(qq, cfg)}\n${delivery}\n\nTrack your order and approve proofs here:\n${trackUrl}\n\n${checkout_url ? "If you didn't finish paying by card, " + shop.name + " will follow up." : "No payment has been taken. " + shop.name + " will contact you to confirm the details and send an invoice."}\n\nQuestions? Just reply to this email.` })
    ]));
    later(env.DB.prepare("UPDATE carts SET recovered = 1 WHERE shop_id = ? AND email = ? AND recovered = 0").bind(shop.id, email).run());
    if (textsOn) later(textOrder(env, shop.id, orderId, `Thanks for your order #${number}. We’ll text you when there’s news. Track it: ${trackUrl} Reply STOP to opt out.`));
    later(runAutomations(env, shop.id, orderId, "placed"));
    return json({ order: { number, total_cents: q.total, track_url: trackUrl, deposit_cents: checkout_url ? deposit : 0 }, checkout_url, payment_note });
  }

  /* ---------- customers: artwork uploads for the designer ---------- */
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/upload$/)) && method === "POST") {
    if (await limited(env, "cupload:" + ip, 60, 60)) return fail("Too many uploads from this network. Try again in an hour.", 429);
    const shop = await env.DB.prepare("SELECT id, status, trial_ends_at FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop || !shopOpen(shop)) return fail("We couldn’t find that store.", 404);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const f = await saveArt(env, shop.id, b.data); if (f.error) return fail(f.error);
    return json({ id: f.id, url: "/api/files/" + f.id });
  }
  if ((m = path.match(/^\/api\/track\/([A-Za-z0-9_-]{20,40})\/proofs\/([a-f0-9-]{36})$/)) && method === "POST") {
    if (await limited(env, "proof:" + ip, 30, 60)) return fail("Too many requests. Wait a few minutes.", 429);
    const o = await env.DB.prepare("SELECT o.id, o.number, o.status, o.shop_id, s.name AS shop_name, u.email AS owner_email, c.name AS customer, c.email FROM orders o JOIN shops s ON s.id = o.shop_id JOIN users u ON u.id = s.owner_id JOIN customers c ON c.id = o.customer_id WHERE o.track_token = ?").bind(m[1]).first();
    if (!o) return fail("Order not found.", 404);
    const p = await env.DB.prepare("SELECT id, status FROM proofs WHERE id = ? AND order_id = ?").bind(m[2], o.id).first();
    if (!p) return fail("Proof not found.", 404);
    if (p.status !== "pending") return fail("You already answered this proof.", 409);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const approve = b.decision === "approve", reply = str(b.reply, 1000);
    if (!approve && reply.length < 3) return fail("Tell the shop what you’d like changed.");
    await env.DB.batch([
      env.DB.prepare("UPDATE proofs SET status = ?, reply = ?, answered_at = ? WHERE id = ?").bind(approve ? "approved" : "changes", reply, now(), p.id),
      ...(approve && (o.status === "new" || o.status === "proof_sent") ? [env.DB.prepare("UPDATE orders SET status = 'approved', updated_at = ? WHERE id = ?").bind(now(), o.id)] : [])
    ]);
    later(sendMail(env, { to: o.owner_email, replyTo: o.email, subject: approve ? `Proof approved for order #${o.number}` : `Changes requested on order #${o.number}`,
      text: `${o.customer} ${approve ? "approved the proof" : "asked for changes"} on order #${o.number}.${reply ? "\n\nTheir note:\n" + reply : ""}\n\nOpen the order: ${new URL(req.url).origin}/dashboard` }));
    return json({ ok: true });
  }

  /* ---------- public order tracking (private link per order) ---------- */
  if ((m = path.match(/^\/api\/track\/([A-Za-z0-9_-]{20,40})$/)) && method === "GET") {
    if (await limited(env, "track:" + ip, 300, 60)) return fail("Too many requests. Wait a minute.", 429);
    const o = await env.DB.prepare(`SELECT o.*, s.name AS shop_name, s.slug, s.brand_color, s.checkout, s.layout, s.contact_email, s.policy, s.plan AS shop_plan, s.status AS shop_status, s.trial_ends_at AS shop_trial, (s.payments_on AND s.stripe_account IS NOT NULL) AS shop_pay, ow.email AS owner_email, c.name AS customer FROM orders o JOIN shops s ON s.id = o.shop_id JOIN users ow ON ow.id = s.owner_id JOIN customers c ON c.id = o.customer_id WHERE o.track_token = ?`).bind(m[1]).first();
    if (!o) return fail("We couldn’t find that order. Check the link in your email.", 404);
    const back = str(new URL(req.url).searchParams.get("paid"), 200);
    if (back && back === o.stripe_session && o.payment !== "paid" && env.STRIPE_SECRET_KEY) {
      const acct = await env.DB.prepare("SELECT stripe_account FROM shops WHERE id = ?").bind(o.shop_id).first();
      try { const sess = await stripe(env, "GET", "/v1/checkout/sessions/" + back, null, acct && acct.stripe_account); if (sess.payment_status === "paid") { await markPaid(env, back, sess.amount_total, o.id); const f = await env.DB.prepare("SELECT payment, paid_cents FROM orders WHERE id = ?").bind(o.id).first(); o.payment = f.payment; o.paid_cents = f.paid_cents; } } catch (e) { console.error("confirm", e.message); }
    }
    const { results } = await env.DB.prepare("SELECT product_name, color, sizes, qty, unit_cents, image, blank, mockup_file_id, design FROM order_items WHERE order_id = ?").bind(o.id).all();
    const cfg = checkoutCfg(o);
    let color = o.brand_color; try { const L = JSON.parse(o.layout || "{}"); if (L.theme && /^#[0-9a-f]{6}$/i.test(L.theme.color)) color = L.theme.color; } catch (e) {}
    const proofs = await trackProofs(env, o.id);
    return json({ order: {
      number: o.number, status: o.status, payment: o.payment, created_at: o.created_at, updated_at: o.updated_at, customer: o.customer.split(" ")[0],
      subtotal_cents: o.subtotal_cents ?? o.total_cents, discount_cents: o.discount_cents || 0, shipping_cents: o.shipping_cents || 0, tax_cents: o.tax_cents || 0, total_cents: o.total_cents, tax_label: cfg.tax_label, coupon_code: o.coupon_code,
      ship_method: o.ship_method, pickup_note: o.ship_method === "pickup" ? cfg.pickup_note : "", city: o.ship_address ? (JSON.parse(o.ship_address).city + ", " + JSON.parse(o.ship_address).state) : "",
      tracking_number: o.tracking_number, carrier: o.carrier,
      items: results.map((r) => ({ name: r.product_name, color: r.color, sizes: JSON.parse(r.sizes), qty: r.qty, unit_cents: r.unit_cents, image: r.image, blank: r.blank, mockup_url: r.mockup_file_id ? "/api/files/" + r.mockup_file_id : null, box: r.design ? (JSON.parse(r.design).box || null) : null })),
      proofs
    }, can_pay: (o.payment === "pending" || o.payment === "deposit") && o.status !== "canceled" && !!o.shop_pay, paid_cents: o.paid_cents || 0, shop: { name: o.shop_name, slug: o.slug, color, white_label: proOn({ plan: o.shop_plan, status: o.shop_status, trial_ends_at: o.shop_trial }), contact_email: o.contact_email || o.owner_email, policy: o.policy || null } });
  }

  /* ---------- customer pays later from their tracking page ---------- */
  if ((m = path.match(/^\/api\/track\/([A-Za-z0-9_-]{16,64})\/pay$/)) && method === "POST") {
    if (await limited(env, "pay:" + (req.headers.get("cf-connecting-ip") || "local"), 20, 60)) return fail("Too many tries. Try again in a few minutes.", 429);
    const o = await env.DB.prepare("SELECT o.id, o.number, o.total_cents, o.paid_cents, o.payment, o.status, o.track_token, c.email, s.id AS sid, s.name AS shop_name, s.stripe_account, s.payments_on, s.status AS shop_status, s.trial_ends_at FROM orders o JOIN shops s ON s.id = o.shop_id JOIN customers c ON c.id = o.customer_id WHERE o.track_token = ?").bind(m[1]).first();
    if (!o) return fail("We couldn’t find that order.", 404);
    if (o.payment === "paid") return fail("This order is already paid.");
    if (o.status === "canceled") return fail("This order was canceled.");
    if (!o.payments_on || !o.stripe_account || !env.STRIPE_SECRET_KEY) return fail("This shop isn’t taking card payments right now. Contact the shop to pay.");
    const origin = new URL(req.url).origin;
    try {
      const sess = await stripe(env, "POST", "/v1/checkout/sessions", {
        mode: "payment", customer_email: o.email, client_reference_id: o.id, metadata: { order_id: o.id, shop_id: o.sid },
        line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: o.total_cents - (o.paid_cents || 0), product_data: { name: o.paid_cents ? `Balance for order #${o.number} from ${o.shop_name}` : `Order #${o.number} from ${o.shop_name}` } } }],
        success_url: `${origin}/track/${o.track_token}?paid={CHECKOUT_SESSION_ID}`, cancel_url: `${origin}/track/${o.track_token}`
      }, o.stripe_account);
      await env.DB.prepare("UPDATE orders SET payment = CASE WHEN paid_cents > 0 THEN 'deposit' ELSE 'pending' END, stripe_session = ?, updated_at = ? WHERE id = ?").bind(sess.id, now(), o.id).run();
      return json({ url: sess.url });
    } catch (e) { console.error("repay", e.message); return fail("Card payment isn’t available right now. Try again soon, or contact the shop.", 502); }
  }

  /* ---------- Pro: sales reports ---------- */
  if ((path === "/api/reports" || path === "/api/reports/orders.csv") && method === "GET") {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop;
    if (!shop) return fail("Set up your store first.", 404);
    if (!proOn(shop)) return fail("Sales reports are part of the Pro plan.", 403);
    const sp = new URL(req.url).searchParams, day = 864e5;
    let to = Number(sp.get("to")) || now(), from = Number(sp.get("from")) || to - 30 * day;
    if (!(from < to) || to - from > 3 * 366 * day) return fail("Pick a date range of up to three years.");
    const where = "o.shop_id = ? AND o.created_at >= ? AND o.created_at < ? AND o.status != 'canceled'";
    if (path.endsWith(".csv")) {
      const { results } = await env.DB.prepare(`SELECT o.number, o.created_at, o.status, o.payment, o.subtotal_cents, o.discount_cents, o.shipping_cents, o.tax_cents, o.total_cents, o.coupon_code, o.ship_method, c.name, c.email, (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) AS pieces FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? AND o.created_at >= ? AND o.created_at < ? ORDER BY o.number`).bind(shop.id, from, to).all();
      const cell = (v) => { let t = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
      const money = (c) => (c == null ? "" : (c / 100).toFixed(2));
      const rows = [["Order", "Date", "Customer", "Email", "Status", "Payment", "Pieces", "Subtotal", "Discount", "Shipping", "Tax", "Total", "Coupon", "Delivery"]]
        .concat(results.map((r) => [r.number, new Date(r.created_at).toISOString().slice(0, 10), r.name, r.email, r.status, r.payment, r.pieces, money(r.subtotal_cents ?? r.total_cents), money(r.discount_cents), money(r.shipping_cents), money(r.tax_cents), money(r.total_cents), r.coupon_code, r.ship_method]));
      return new Response("\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${shop.slug}-orders.csv"`, "cache-control": "no-store" } });
    }
    const b = (q) => env.DB.prepare(q).bind(shop.id, from, to);
    const [tot, byProduct, byCoupon, top, byDay, costs, extra] = await env.DB.batch([
      b(`SELECT COUNT(*) AS orders, COALESCE(SUM(o.total_cents),0) AS sales, COALESCE(SUM(CASE WHEN o.payment = 'paid' THEN o.total_cents ELSE 0 END),0) AS paid, COALESCE(SUM(o.discount_cents),0) AS discounts, COALESCE(SUM(o.shipping_cents),0) AS shipping, COALESCE(SUM(o.tax_cents),0) AS tax, COUNT(DISTINCT o.customer_id) AS customers, (SELECT COALESCE(SUM(i.qty),0) FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${where}) AS pieces FROM orders o WHERE ${where}`).bind(shop.id, from, to, shop.id, from, to),
      b(`SELECT i.product_name AS name, SUM(i.qty) AS pieces, SUM(i.qty * i.unit_cents) AS sales, SUM(i.qty * i.cost_cents) AS cost, COUNT(DISTINCT o.id) AS orders FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${where} GROUP BY i.product_name ORDER BY sales DESC LIMIT 20`),
      b(`SELECT o.coupon_code AS code, COUNT(*) AS orders, SUM(o.discount_cents) AS discount, SUM(o.total_cents) AS sales FROM orders o WHERE ${where} AND o.coupon_code IS NOT NULL GROUP BY o.coupon_code ORDER BY orders DESC LIMIT 20`),
      b(`SELECT c.name, c.email, COUNT(*) AS orders, SUM(o.total_cents) AS sales FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${where} GROUP BY o.customer_id ORDER BY sales DESC LIMIT 10`),
      b(`SELECT CAST(o.created_at / 86400000 AS INTEGER) AS d, COUNT(*) AS orders, SUM(o.total_cents) AS sales FROM orders o WHERE ${where} GROUP BY d ORDER BY d`),
      b(`SELECT COALESCE(SUM(i.qty * i.cost_cents),0) AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE ${where}`),
      b(`SELECT COALESCE(SUM(e.cents),0) AS n FROM order_expenses e JOIN orders o ON o.id = e.order_id WHERE ${where}`)
    ]);
    const T = tot.results[0]; T.costs = costs.results[0].n; T.expenses = extra.results[0].n; T.profit = T.sales - T.shipping - T.tax - T.costs - T.expenses;
    return json({ from, to, totals: T, products: byProduct.results, coupons: byCoupon.results, customers: top.results, days: byDay.results.map((r) => ({ day: r.d * day, orders: r.orders, sales: r.sales })) });
  }

  /* ---------- Pro: automatic reminder settings ---------- */
  if (path === "/api/reminders" && (method === "GET" || method === "PUT")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop;
    if (!shop) return fail("Set up your store first.", 404);
    if (method === "PUT") {
      if (sf.role !== "owner") return ownerOnly();
      if (!proOn(shop)) return fail("Automatic reminders are part of the Pro plan.", 403);
      const b = (await readJson(req)) || {};
      const cfg = { proofs: !!b.proofs, proof_days: intIn(b.proof_days, 1, 14, 2), unpaid: !!b.unpaid, unpaid_days: intIn(b.unpaid_days, 1, 14, 3), carts: !!b.carts };
      await env.DB.prepare("UPDATE shops SET reminders = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(cfg), now(), shop.id).run();
      return json({ reminders: cfg, pro: true });
    }
    return json({ reminders: reminderCfg(shop), pro: proOn(shop), role: sf.role });
  }

  /* ---------- packing slips and invoices (Growth), printable or saved as PDF ---------- */
  if ((m = path.match(/^\/print\/(order|batch)\/([a-f0-9-]{36})$/)) && method === "GET") {
    const u = await currentUser(env, req);
    if (!u) return new Response(null, { status: 302, headers: { location: "/login" } });
    const shop = (await shopForUser(env, u)).shop;
    if (!shop) return fail("Set up your store first.", 404);
    const page = (title, body) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>
      *{box-sizing:border-box}body{font:14px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Arial,sans-serif;color:#17171b;margin:0;background:#f3f2ee}
      .doc{background:#fff;max-width:800px;margin:24px auto;padding:44px 48px;box-shadow:0 2px 12px rgba(0,0,0,.08);page-break-after:always}.doc:last-of-type{page-break-after:auto}
      .top{display:flex;justify-content:space-between;gap:24px;border-bottom:2px solid #17171b;padding-bottom:16px;margin-bottom:20px}h1{font-size:26px;margin:0 0 4px}.shop{font-size:18px;font-weight:800}.muted{color:#666}
      .two{display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-bottom:22px}.lbl{font-size:11px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:#666;margin-bottom:4px}
      table{width:100%;border-collapse:collapse}th{text-align:left;font-size:11px;letter-spacing:.05em;text-transform:uppercase;color:#666;border-bottom:1px solid #ccc;padding:8px 6px}td{padding:10px 6px;border-bottom:1px solid #eee;vertical-align:top}.r{text-align:right}
      .box{width:18px;height:18px;border:1.5px solid #17171b;border-radius:3px;display:inline-block}.tot{margin-left:auto;width:300px;margin-top:14px}.tot div{display:flex;justify-content:space-between;padding:4px 0}.tot .big{font-weight:800;font-size:17px;border-top:2px solid #17171b;margin-top:6px;padding-top:8px}
      .note{margin-top:22px;padding:12px 14px;background:#f6f5f1;border-radius:6px;white-space:pre-line}.bar{max-width:800px;margin:16px auto 0;display:flex;gap:8px;justify-content:flex-end}.bar button{font:inherit;font-weight:700;padding:10px 18px;border-radius:8px;border:0;background:#17171b;color:#fff;cursor:pointer}
      @media print{body{background:#fff}.doc{box-shadow:none;margin:0;max-width:none;padding:0 4px}.bar{display:none}}
    </style></head><body><div class="bar"><button type="button" onclick="print()">Print or save as PDF</button></div>${body}</body></html>`, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
    const h = (x) => String(x ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const doc = async (oid, kind) => {
      const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(oid, shop.id).first();
      if (!o) return "";
      const { results: items } = await env.DB.prepare("SELECT product_name, color, sizes, qty, unit_cents, inks FROM order_items WHERE order_id = ?").bind(o.id).all();
      const addr = o.ship_address ? JSON.parse(o.ship_address) : null, cfg = checkoutCfg(shop), when = new Date(o.created_at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
      const sizes = (x) => Object.entries(JSON.parse(x.sizes)).map(([k, n]) => `${h(k)} × ${n}`).join(", ");
      const name = (x) => `<b>${h(x.product_name)}</b><br><span class="muted">${h(x.color)}${x.inks ? ` · ${x.inks} print color${x.inks > 1 ? "s" : ""}` : ""}</span>`;
      const head = `<div class="top"><div><div class="shop">${h(shop.name)}</div><div class="muted">${h(shop.contact_email || u.email)}</div></div><div style="text-align:right"><h1>${kind === "slip" ? "Packing slip" : "Invoice"}</h1><div>Order #${o.number}</div><div class="muted">${when}</div></div></div>
        <div class="two"><div><div class="lbl">${kind === "slip" ? "Ship to" : "Bill to"}</div><b>${h(o.customer)}</b><br>${addr ? `${h(addr.line1)}${addr.line2 ? "<br>" + h(addr.line2) : ""}<br>${h(addr.city)}, ${h(addr.state)} ${h(addr.zip)}` : `<span class="muted">${o.ship_method === "pickup" ? "Local pickup" : "Delivery arranged with the shop"}</span>`}${kind === "invoice" ? `<br>${h(o.email)}` : ""}</div>
        <div><div class="lbl">${kind === "slip" ? "Delivery" : "Payment"}</div>${kind === "slip" ? (o.tracking_number ? `${h((o.carrier || "").toUpperCase())} ${h(o.tracking_number)}` : o.ship_method === "pickup" ? "Local pickup" : "Shipping") : o.payment === "paid" ? "Paid in full" : o.paid_cents ? `Deposit paid: ${usd(o.paid_cents)}<br><b>Balance due: ${usd(o.total_cents - o.paid_cents)}</b>` : `<b>Amount due: ${usd(o.total_cents)}</b>`}</div></div>`;
      if (kind === "slip") return `<section class="doc">${head}<table><thead><tr><th>Item</th><th>Sizes</th><th class="r">Pieces</th><th class="r">Packed</th></tr></thead><tbody>${items.map((x) => `<tr><td>${name(x)}</td><td>${sizes(x)}</td><td class="r">${x.qty}</td><td class="r"><span class="box"></span></td></tr>`).join("")}</tbody></table>
        <p style="margin-top:14px"><b>${items.reduce((n, x) => n + x.qty, 0)} pieces in total.</b></p>${o.notes ? `<div class="note"><b>Notes:</b> ${h(o.notes)}</div>` : ""}<p class="muted" style="margin-top:26px">Thanks for your order! Questions? Email ${h(shop.contact_email || u.email)}.</p></section>`;
      const sub = o.subtotal_cents ?? o.total_cents;
      return `<section class="doc">${head}<table><thead><tr><th>Item</th><th>Sizes</th><th class="r">Qty</th><th class="r">Each</th><th class="r">Total</th></tr></thead><tbody>${items.map((x) => `<tr><td>${name(x)}</td><td>${sizes(x)}</td><td class="r">${x.qty}</td><td class="r">${usd(x.unit_cents)}</td><td class="r">${usd(x.qty * x.unit_cents)}</td></tr>`).join("")}</tbody></table>
        <div class="tot"><div><span>Subtotal</span><span>${usd(sub)}</span></div>${o.discount_cents ? `<div><span>Discount${o.coupon_code ? " (" + h(o.coupon_code) + ")" : ""}</span><span>−${usd(o.discount_cents)}</span></div>` : ""}${o.shipping_cents ? `<div><span>Shipping</span><span>${usd(o.shipping_cents)}</span></div>` : ""}${o.tax_cents ? `<div><span>${h(cfg.tax_label)}</span><span>${usd(o.tax_cents)}</span></div>` : ""}<div class="big"><span>Total</span><span>${usd(o.total_cents)}</span></div>${o.paid_cents ? `<div><span>Paid</span><span>−${usd(Math.min(o.paid_cents, o.total_cents))}</span></div><div class="big"><span>Balance due</span><span>${usd(Math.max(0, o.total_cents - o.paid_cents))}</span></div>` : ""}</div>
        ${shop.policy ? `<div class="note"><b>Returns and refunds:</b> ${h(shop.policy)}</div>` : ""}<p class="muted" style="margin-top:26px">Thank you for your business. ${h(shop.name)} · ${h(shop.contact_email || u.email)}</p></section>`;
    };
    if (m[1] === "order") {
      if (!growthOn(shop)) return fail("Packing slips and invoices are part of the Growth and Pro plans.", 403);
      const kind = new URL(req.url).searchParams.get("doc") === "invoice" ? "invoice" : "slip";
      const body = await doc(m[2], kind); if (!body) return fail("Order not found.", 404);
      return page(kind === "slip" ? "Packing slip" : "Invoice", body);
    }
    if (!proOn(shop)) return fail("Batches are part of the Pro plan.", 403);
    const bt = await env.DB.prepare("SELECT * FROM batches WHERE id = ? AND shop_id = ?").bind(m[2], shop.id).first();
    if (!bt) return fail("Batch not found.", 404);
    const parts = []; for (const oid of JSON.parse(bt.orders)) parts.push(await doc(oid, "slip"));
    return page(`Packing slips: ${h(bt.name)}`, parts.join(""));
  }

  /* ---------- an affiliate's private page ---------- */
  if ((m = path.match(/^\/api\/aff\/([A-Za-z0-9_-]{20,40})$/)) && method === "GET") {
    if (await limited(env, "aff:" + (req.headers.get("cf-connecting-ip") || "local"), 120, 60)) return fail("Too many tries. Wait a few minutes.", 429);
    const t = await env.DB.prepare("SELECT t.*, s.name AS shop_name, s.slug AS shop_slug, s.brand_color, s.plan, s.status AS shop_status, s.trial_ends_at FROM team_stores t JOIN shops s ON s.id = t.shop_id WHERE t.aff_token = ? AND t.aff_rate IS NOT NULL").bind(m[1]).first();
    if (!t) return fail("We couldn’t find that page. Ask the shop for your link.", 404);
    const { results } = await env.DB.prepare("SELECT o.number, o.created_at, o.payment, COALESCE(o.subtotal_cents, o.total_cents) - o.discount_cents AS sales, (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) AS pieces FROM orders o WHERE o.team_store_id = ? AND o.status != 'canceled' ORDER BY o.created_at DESC LIMIT 100").bind(t.id).all();
    const sales = results.reduce((n, r) => n + r.sales, 0);
    return json({ name: t.aff_name, store: t.name, shop: t.shop_name, color: t.brand_color, link: `https://${MAIN_HOST}/s/${t.shop_slug}/${t.slug}`, open: teamOpen(t) && proOn({ plan: t.plan, status: t.shop_status, trial_ends_at: t.trial_ends_at }), closes_at: t.closes_at,
      rate: t.aff_rate, orders: results.length, pieces: results.reduce((n, r) => n + r.pieces, 0), sales, earned: Math.round(sales * t.aff_rate / 100),
      recent: results.slice(0, 25).map((r) => ({ number: r.number, date: r.created_at, pieces: r.pieces, earned: Math.round(r.sales * t.aff_rate / 100) })) });
  }

  /* ---------- saved carts (for one reminder email) ---------- */
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/cart$/)) && method === "POST") {
    if (await limited(env, "cart:" + (req.headers.get("cf-connecting-ip") || "local"), 60, 60)) return json({ ok: false });
    const shop = await env.DB.prepare("SELECT id, plan, status, trial_ends_at, reminders FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop || !proOn(shop) || !reminderCfg(shop).carts) return json({ ok: false });
    const b = (await readJson(req)) || {}, email = str(b.email, 254).toLowerCase();
    if (!emailOk(email) || !Array.isArray(b.items) || !b.items.length) return json({ ok: false });
    const items = b.items.slice(0, 30).map((x) => ({ product_id: str(x && x.product_id, 40), name: str(x && x.name, 120), color: str(x && x.color, 40), sizes: x && typeof x.sizes === "object" ? Object.fromEntries(Object.entries(x.sizes).slice(0, 12).map(([k, v]) => [str(k, 8), intIn(v, 0, 10000, 0)])) : {} })).filter((x) => x.product_id);
    if (!items.length) return json({ ok: false });
    const t = now(), team = b.team ? slugify(str(b.team, 44)) || null : null;
    const cur = await env.DB.prepare("SELECT id FROM carts WHERE shop_id = ? AND email = ? AND emailed_at IS NULL AND recovered = 0").bind(shop.id, email).first();
    if (cur) await env.DB.prepare("UPDATE carts SET items = ?, name = ?, team = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(items), str(b.name, 80), team, t, cur.id).run();
    else await env.DB.prepare("INSERT INTO carts (id, shop_id, email, name, items, team, token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), shop.id, email, str(b.name, 80), JSON.stringify(items), team, b64url(crypto.getRandomValues(new Uint8Array(18))), t, t).run();
    return json({ ok: true });
  }
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/cart\/([A-Za-z0-9_-]{20,40})$/)) && method === "GET") {
    const c = await env.DB.prepare("SELECT c.items FROM carts c JOIN shops s ON s.id = c.shop_id WHERE s.slug = ? AND c.token = ?").bind(m[1], m[2]).first();
    if (!c) return fail("That cart link has expired.", 404);
    return json({ items: JSON.parse(c.items) });
  }
  if ((m = path.match(/^\/api\/unsub\/([A-Za-z0-9_-]{20,40})$/)) && (method === "GET" || method === "POST")) {
    const c = await env.DB.prepare("SELECT c.shop_id, c.email, s.name FROM carts c JOIN shops s ON s.id = c.shop_id WHERE c.token = ?").bind(m[1]).first();
    const page = (msg) => new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Unsubscribed</title></head><body style="font:16px/1.5 system-ui,sans-serif;max-width:480px;margin:80px auto;padding:0 20px;color:#17171b"><h1 style="font-size:26px">Unsubscribed</h1><p>${msg}</p></body></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    if (!c) return page("That link has expired, but you won’t get cart reminders from it.");
    await env.DB.prepare("INSERT OR IGNORE INTO mail_optout (shop_id, email, created_at) VALUES (?, ?, ?)").bind(c.shop_id, c.email, now()).run();
    return page(`You won’t get cart reminders from ${c.name.replace(/[<>&"]/g, "")} again. Order emails, like receipts and shipping updates, still arrive.`);
  }

  /* ---------- quote requests from a store, and the customer's quote page ---------- */
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/quote-request$/)) && method === "POST") {
    if (await limited(env, "qreq:" + (req.headers.get("cf-connecting-ip") || "local"), 10, 60)) return fail("Too many requests from this network. Try again in an hour.", 429);
    const shop = await env.DB.prepare("SELECT s.*, u.email AS owner_email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.slug = ?").bind(m[1]).first();
    if (!shop || !shopOpen(shop)) return fail("This store isn’t taking requests right now.", 404);
    const b = (await readJson(req)) || {};
    const name = str(b.name, 80), email = str(b.email, 254).toLowerCase(), request = str(b.request, 2000);
    if (!name) return fail("Please enter your name.");
    if (!emailOk(email)) return fail("Please enter a valid email address.");
    if (request.length < 5) return fail("Tell the shop what you need: the item, colors, where the print goes.");
    let art = null;
    if (b.art_file_id) { const f = await env.DB.prepare("SELECT id FROM files WHERE id = ? AND shop_id = ?").bind(str(b.art_file_id, 40), shop.id).first(); art = f ? f.id : null; }
    const t = now(), id = crypto.randomUUID(), token = b64url(crypto.getRandomValues(new Uint8Array(18)));
    for (let i = 0; i < 3; i++) {
      const last = await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM quotes WHERE shop_id = ?").bind(shop.id).first();
      try {
        await env.DB.prepare("INSERT INTO quotes (id, shop_id, number, token, status, name, email, phone, request, pieces, needed_by, art_file_id, tax_rate, created_at, updated_at) VALUES (?, ?, ?, ?, 'requested', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(id, shop.id, last.n + 1, token, name, email, str(b.phone, 40), request, intIn(b.pieces, 1, 1000000, 0) || null, Number(b.needed_by) > 0 ? Number(b.needed_by) : null, art, checkoutCfg(shop).tax_mode === "rate" ? checkoutCfg(shop).tax_rate : 0, t, t).run();
        later(sendMail(env, { to: shop.contact_email || shop.owner_email, replyTo: email, subject: `Quote request #Q${last.n + 1} from ${name}`, text: `${name} (${email}${b.phone ? ", " + str(b.phone, 40) : ""}) asked for a quote:\n\n${request}${b.pieces ? `\n\nPieces: ${intIn(b.pieces, 1, 1000000, 0)}` : ""}${Number(b.needed_by) > 0 ? `\nNeeded by: ${new Date(Number(b.needed_by)).toDateString()}` : ""}\n\nOpen it in your dashboard: https://${MAIN_HOST}/dashboard?v=quotes` }));
        later(sendMail(env, { to: email, replyTo: shop.contact_email || shop.owner_email, fromName: shopSender(shop), subject: `We got your quote request, ${shop.name}`, text: `Hi ${name.split(" ")[0]},\n\nThanks for asking ${shop.name} for a quote. Here’s what you sent:\n\n${request}\n\nThe shop will email you a price. Questions? Reply to this email.\n\n${shop.name}` }));
        return json({ ok: true, number: last.n + 1 });
      } catch (e) { if (i === 2) throw e; }
    }
  }
  if ((m = path.match(/^\/api\/quote\/([A-Za-z0-9_-]{20,40})(\/(approve|changes|decline))?$/))) {
    const q = await env.DB.prepare("SELECT q.*, s.name AS shop_name, s.slug, s.brand_color, s.contact_email, s.plan, s.status AS shop_status, s.trial_ends_at, s.stripe_account, s.payments_on, s.checkout, u.email AS owner_email FROM quotes q JOIN shops s ON s.id = q.shop_id JOIN users u ON u.id = s.owner_id WHERE q.token = ?").bind(m[1]).first();
    if (!q || ["requested", "draft"].includes(q.status)) return fail("We couldn’t find that quote. Check the link in your email.", 404);
    const shopLike = { id: q.shop_id, name: q.shop_name, plan: q.plan, status: q.shop_status, trial_ends_at: q.trial_ends_at, contact_email: q.contact_email };
    const view = () => json({ quote: { ...quoteView(q), email: undefined, phone: undefined }, shop: { name: q.shop_name, color: q.brand_color, contact_email: q.contact_email || q.owner_email, white_label: proOn(shopLike), cards: !!(q.payments_on && q.stripe_account && env.STRIPE_SECRET_KEY) } });
    if (method === "GET" && !m[2]) return view();
    if (method !== "POST" || !m[3]) return fail("Not found.", 404);
    if (await limited(env, "qact:" + (req.headers.get("cf-connecting-ip") || "local"), 30, 60)) return fail("Too many tries. Wait a few minutes.", 429);
    if (q.status === "approved") return fail("This quote is already approved.");
    if (!["sent", "changes"].includes(q.status) || quoteExpired(q)) return fail(quoteExpired(q) ? "This quote has expired. Ask the shop for a new one." : "This quote can’t be changed now.");
    const b = (await readJson(req)) || {}, t = now(), notify = (subject, text) => later(sendMail(env, { to: q.contact_email || q.owner_email, replyTo: q.email, subject, text: `${text}\n\nOpen it: https://${MAIN_HOST}/dashboard?v=quotes` }));
    if (m[3] === "changes" || m[3] === "decline") {
      const reply = str(b.message, 1000);
      if (m[3] === "changes" && reply.length < 2) return fail("Tell the shop what to change.");
      await env.DB.prepare("UPDATE quotes SET status = ?, reply = ?, answered_at = ?, updated_at = ? WHERE id = ?").bind(m[3] === "changes" ? "changes" : "declined", reply, t, t, q.id).run();
      notify(m[3] === "changes" ? `Changes asked on quote #Q${q.number}` : `Quote #Q${q.number} was declined`, `${q.name} ${m[3] === "changes" ? "asked for changes to" : "declined"} quote #Q${q.number}.${reply ? `\n\nThey said:\n"${reply}"` : ""}`);
      Object.assign(q, { status: m[3] === "changes" ? "changes" : "declined", reply, answered_at: t });
      return view();
    }
    // approve: turn the quote into an order
    const tot = quoteTotals(q), items = JSON.parse(q.items || "[]");
    let cust = await env.DB.prepare("SELECT id FROM customers WHERE shop_id = ? AND email = ?").bind(q.shop_id, q.email).first();
    if (!cust) { cust = { id: crypto.randomUUID() }; await env.DB.prepare("INSERT INTO customers (id, shop_id, name, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(cust.id, q.shop_id, q.name, q.email, q.phone, t).run(); }
    const orderId = crypto.randomUUID(), track = b64url(crypto.getRandomValues(new Uint8Array(18)));
    const ownRows = (await env.DB.prepare("SELECT id, cost_cents FROM products WHERE shop_id = ?").bind(q.shop_id).all()).results, own = new Set(ownRows.map((r) => r.id)), costOf = new Map(ownRows.map((r) => [r.id, r.cost_cents || 0]));
    let number = 1001;
    for (let i = 0; i < 3; i++) {
      number = (await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM orders WHERE shop_id = ?").bind(q.shop_id).first()).n + 1;
      try {
        const claim = await env.DB.prepare("UPDATE quotes SET status = 'approved', order_id = ?, answered_at = ?, updated_at = ? WHERE id = ? AND status IN ('sent', 'changes')").bind(orderId, t, t, q.id).run();
        if (!claim.meta.changes) return fail("This quote was just approved.");
        try {
          await env.DB.batch([
            env.DB.prepare("INSERT INTO orders (id, shop_id, number, customer_id, status, total_cents, notes, created_at, updated_at, subtotal_cents, discount_cents, shipping_cents, tax_cents, track_token) VALUES (?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(orderId, q.shop_id, number, cust.id, tot.total, `From quote #Q${q.number}.${q.request ? "\n" + q.request : ""}`.slice(0, 1000), t, t, tot.subtotal, tot.discount, tot.shipping, tot.tax, track),
            ...items.map((x) => env.DB.prepare("INSERT INTO order_items (cost_cents, id, order_id, product_id, product_name, blank, color, sizes, qty, unit_cents, art_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
              .bind(costOf.get(x.product_id) || 0, crypto.randomUUID(), orderId, x.product_id && own.has(x.product_id) ? x.product_id : null, x.name, "custom", x.color || "", JSON.stringify(Object.keys(x.sizes || {}).length ? x.sizes : { Qty: x.qty }), x.qty, x.unit_cents, q.art_file_id || null))
          ]);
        } catch (e) { await env.DB.prepare("UPDATE quotes SET status = 'sent', order_id = NULL WHERE id = ?").bind(q.id).run(); throw e; }
        break;
      } catch (e) { if (i === 2) throw e; }
    }
    const origin = new URL(req.url).origin, trackUrl = `${origin}/track/${track}`;
    let checkout_url = null;
    const qDeposit = depositFor(shopLike, checkoutCfg(q), tot.total);
    if (q.payments_on && q.stripe_account && env.STRIPE_SECRET_KEY && tot.total > 0) {
      try {
        if (qDeposit) await env.DB.prepare("UPDATE orders SET deposit_cents = ? WHERE id = ?").bind(qDeposit, orderId).run();
        const sess = await stripe(env, "POST", "/v1/checkout/sessions", { mode: "payment", customer_email: q.email, client_reference_id: orderId, metadata: { order_id: orderId, shop_id: q.shop_id },
          line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: qDeposit || tot.total, product_data: { name: qDeposit ? `Deposit for quote #Q${q.number} (${usd(qDeposit)} of ${usd(tot.total)})` : `Quote #Q${q.number} from ${q.shop_name}` } } }],
          success_url: `${trackUrl}?paid={CHECKOUT_SESSION_ID}`, cancel_url: trackUrl }, q.stripe_account);
        await env.DB.prepare("UPDATE orders SET payment = 'pending', stripe_session = ? WHERE id = ?").bind(sess.id, orderId).run();
        checkout_url = sess.url;
      } catch (e) { console.error("quote checkout", e.message); }
    }
    later(runAutomations(env, q.shop_id, orderId, "placed"));
    later(runAutomations(env, q.shop_id, orderId, "status:approved"));
    notify(`Quote #Q${q.number} approved, now order #${number}`, `${q.name} approved quote #Q${q.number} (${usd(tot.total)}). It’s now order #${number}${checkout_url ? ", and they’re paying by card" : ""}.`);
    later(sendMail(env, { to: q.email, replyTo: q.contact_email || q.owner_email, fromName: shopSender(shopLike), subject: `Order #${number} from ${q.shop_name}`, text: `Hi ${q.name.split(" ")[0]},\n\nThanks for approving quote #Q${q.number}. It’s now order #${number} (${usd(tot.total)}).\n\nTrack your order here:\n${trackUrl}\n\n${q.shop_name}` }));
    return json({ ok: true, order_number: number, track_url: trackUrl, checkout_url });
  }

  /* ---------- card payment confirmation (customer returns from Stripe) ---------- */
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/paid$/)) && method === "GET") {
    const sid = str(new URL(req.url).searchParams.get("session"), 200);
    const shop = await env.DB.prepare("SELECT id, stripe_account FROM shops WHERE slug = ?").bind(m[1]).first();
    if (!shop || !/^cs_[A-Za-z0-9_]{10,190}$/.test(sid)) return fail("Order not found.", 404);
    const o = await env.DB.prepare("SELECT number, total_cents, payment FROM orders WHERE shop_id = ? AND stripe_session = ?").bind(shop.id, sid).first();
    if (!o) return fail("Order not found.", 404);
    if (o.payment !== "paid" && env.STRIPE_SECRET_KEY && shop.stripe_account) {
      try { const sess = await stripe(env, "GET", "/v1/checkout/sessions/" + sid, null, shop.stripe_account); if (sess.payment_status === "paid") { await markPaid(env, sid, sess.amount_total); o.payment = ((await env.DB.prepare("SELECT payment FROM orders WHERE shop_id = ? AND stripe_session = ?").bind(shop.id, sid).first()) || {}).payment || "paid"; } } catch (e) { console.error("confirm", e.message); }
    }
    return json({ order: { number: o.number, total_cents: o.total_cents, paid: o.payment === "paid" } });
  }

  /* ---------- Stripe webhook (payments and account updates on connected accounts) ---------- */
  if (path === "/api/stripe/webhook" && method === "POST") {
    const secrets = [env.STRIPE_WEBHOOK_SECRET, env.STRIPE_BILLING_WEBHOOK_SECRET].filter(Boolean);
    if (!secrets.length) return fail("Webhook not set up.", 503);
    const payload = await req.text(), sigHeader = req.headers.get("stripe-signature");
    let good = false; for (const sec of secrets) if (await verifyStripeSig(sec, payload, sigHeader)) { good = true; break; }
    if (!good) return fail("Bad signature.", 400);
    const ev = JSON.parse(payload), obj = (ev.data && ev.data.object) || {};
    if ((ev.type === "checkout.session.completed" || ev.type === "checkout.session.async_payment_succeeded") && obj.payment_status === "paid") await markPaid(env, obj.id, obj.amount_total, obj.metadata && obj.metadata.order_id);
    if (/^customer\.subscription\.(created|updated|deleted)$/.test(ev.type) && obj.id) {
      const sh = await env.DB.prepare("SELECT id FROM shops WHERE stripe_sub = ? OR id = ?").bind(obj.id, (obj.metadata && obj.metadata.shop_id) || "").first();
      if (sh) await syncSub(env, sh.id, obj);
    }
    if (ev.type === "account.updated" && obj.id) await env.DB.prepare("UPDATE shops SET payments_on = ? WHERE stripe_account = ?").bind(obj.charges_enabled ? 1 : 0, obj.id).run();
    return json({ received: true });
  }


  /* ---------- shop owner: their Inkasaurus plan ---------- */
  if (path.startsWith("/api/billing")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sfB = await shopForUser(env, u);
    let shop = sfB.shop;
    if (!shop) return fail("Set up your store first.", 404);
    if (sfB.role !== "owner") return ownerOnly();
    const origin = new URL(req.url).origin;
    const reload = async () => (shop = await env.DB.prepare("SELECT * FROM shops WHERE id = ?").bind(shop.id).first());
    const view = () => ({ available: !!env.STRIPE_SECRET_KEY, plan: shop.plan, interval: shop.billing_interval, status: shop.status, sub_status: shop.sub_status,
      subscribed: !!shop.stripe_sub, period_end: shop.period_end, cancel_at_end: !!shop.cancel_at_end, trial_ends_at: shop.trial_ends_at, open: shopOpen(shop),
      prices: Object.fromEntries(Object.entries(PLAN_CENTS).map(([k, c]) => [k, { month: c, year: c * 10 }])) });
    const wantPlan = (b) => (b && PLAN_NAMES[b.plan] && (b.interval === "month" || b.interval === "year") ? b : null);
    try {
      if (path === "/api/billing" && method === "GET") {
        if (shop.stripe_sub && env.STRIPE_SECRET_KEY) {
          try { await syncSub(env, shop.id, await stripe(env, "GET", "/v1/subscriptions/" + shop.stripe_sub)); await reload(); } catch (e) { console.error("sub sync", e.message); }
        }
        return json(view());
      }
      if (!env.STRIPE_SECRET_KEY) return fail("Paying for a plan isn’t switched on yet. Your trial keeps everything unlocked.", 503);
      if (path === "/api/billing/checkout" && method === "POST") {
        const b = wantPlan(await readJson(req)); if (!b) return fail("Pick a plan.");
        if (shop.stripe_sub) return fail("You already have a plan. Use Switch plan instead.", 409);
        const trialEnd = Math.floor(Number(shop.trial_ends_at) / 1000);
        const sess = await stripe(env, "POST", "/v1/checkout/sessions", {
          mode: "subscription", client_reference_id: shop.id, allow_promotion_codes: "true",
          ...(shop.stripe_customer ? { customer: shop.stripe_customer } : { customer_email: u.email }),
          line_items: [{ price: await planPrice(env, b.plan, b.interval), quantity: 1 }],
          subscription_data: { metadata: { shop_id: shop.id, plan: b.plan }, ...(trialEnd - Date.now() / 1000 > 2 * 86400 + 600 ? { trial_end: trialEnd } : {}) },
          metadata: { shop_id: shop.id, plan: b.plan },
          success_url: origin + "/dashboard?billing=done&session={CHECKOUT_SESSION_ID}", cancel_url: origin + "/dashboard?billing=cancel"
        });
        return json({ url: sess.url });
      }
      if (path === "/api/billing/confirm" && method === "GET") {
        const sid = str(new URL(req.url).searchParams.get("session"), 200);
        if (!/^cs_[A-Za-z0-9_]{10,190}$/.test(sid)) return fail("Bad request.");
        const sess = await stripe(env, "GET", "/v1/checkout/sessions/" + sid, { expand: ["subscription"] });
        if (sess.client_reference_id !== shop.id) return fail("That checkout belongs to another shop.", 403);
        if (sess.subscription && typeof sess.subscription === "object") { await syncSub(env, shop.id, sess.subscription); await reload(); }
        return json(view());
      }
      if (path === "/api/billing/change" && method === "POST") {
        const b = wantPlan(await readJson(req)); if (!b) return fail("Pick a plan.");
        if (!shop.stripe_sub) return fail("Choose a plan first.", 409);
        const sub = await stripe(env, "GET", "/v1/subscriptions/" + shop.stripe_sub);
        const item = sub.items.data[0];
        const upd = await stripe(env, "POST", "/v1/subscriptions/" + shop.stripe_sub, {
          items: [{ id: item.id, price: await planPrice(env, b.plan, b.interval) }], proration_behavior: "create_prorations",
          cancel_at_period_end: "false", metadata: { shop_id: shop.id, plan: b.plan }
        });
        await syncSub(env, shop.id, upd); await reload();
        return json(view());
      }
      if (path === "/api/billing/portal" && method === "POST") {
        if (!shop.stripe_customer) return fail("Choose a plan first.", 409);
        const ps = await stripe(env, "POST", "/v1/billing_portal/sessions", { customer: shop.stripe_customer, return_url: origin + "/dashboard?billing=back", configuration: await portalConfig(env) });
        return json({ url: ps.url });
      }
    } catch (e) {
      console.error("billing", e.message);
      return fail(e.stripe ? "Stripe said: " + e.message : "Something went wrong with billing. Try again.", 502);
    }
  }

  /* ---------- shop owner: suppliers and payments ---------- */

  /* ---------- connections: OAuth return, Shopify webhooks ---------- */
  if ((m = path.match(/^\/api\/connect\/(shopify|etsy|quickbooks)\/(callback|install)$/)) && method === "GET") {
    const prov = m[1], qs = new URL(req.url).searchParams, back = (ok, msg) => Response.redirect(`${connBase(env, req.url)}/dashboard?v=apps&${ok ? "connected=" + prov : "conn_error=" + encodeURIComponent(msg)}`, 302);
    if (!PROVIDERS[prov].ready(env)) return back(false, `${PROVIDERS[prov].name} isn’t set up for Inkasaurus yet.`);
    if (m[2] === "install") {
      if (prov !== "shopify" || !okShopDomain(qs.get("shop")) || !(await shopifyQueryOk(env, qs))) return back(false, "That link from Shopify didn’t check out.");
      return Response.redirect(`${connBase(env, req.url)}/dashboard?v=apps&shopify_shop=${encodeURIComponent(qs.get("shop"))}`, 302);
    }
    if (qs.get("error")) return back(false, `${PROVIDERS[prov].name} didn’t connect: ${str(qs.get("error_description") || qs.get("error"), 120)}`);
    const state = str(qs.get("state"), 100), code = str(qs.get("code"), 2000);
    const st = state && await env.DB.prepare("SELECT * FROM conn_states WHERE state = ? AND provider = ?").bind(state, prov).first();
    if (st) await env.DB.prepare("DELETE FROM conn_states WHERE state = ?").bind(state).run();
    if (!st || st.created_at < now() - 15 * 60000 || !code) return back(false, "That connection link expired. Try again.");
    try {
      let account, label, tokens;
      if (prov === "shopify") {
        const domain = qs.get("shop");
        if (domain !== st.extra || !(await shopifyQueryOk(env, qs))) return back(false, "That reply from Shopify didn’t check out. Try again.");
        const r = await fetch(shopifyBase(env, domain) + "/admin/oauth/access_token", { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ client_id: env.SHOPIFY_CLIENT_ID, client_secret: env.SHOPIFY_CLIENT_SECRET, code, expiring: 1 }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.access_token) throw new Error("Shopify didn’t give access.");
        account = domain; label = domain; tokens = { access: d.access_token, refresh: d.refresh_token || null, expires: d.expires_in ? now() + d.expires_in * 1000 : 0, refreshed: now() };
      } else if (prov === "etsy") {
        const r = await fetch(etsyApi(env) + "/public/oauth/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: qsBody({ grant_type: "authorization_code", client_id: env.ETSY_KEYSTRING, redirect_uri: connRedirect(env, req.url, "etsy"), code, code_verifier: st.verifier }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.access_token) throw new Error("Etsy didn’t give access.");
        tokens = { access: d.access_token, refresh: d.refresh_token, expires: now() + (d.expires_in || 3600) * 1000, refreshed: now() };
        const uid = String(d.access_token).split(".")[0];
        const sh = await fetch(`${etsyApi(env)}/application/users/${uid}/shops`, { headers: { "x-api-key": `${env.ETSY_KEYSTRING}:${env.ETSY_SHARED_SECRET}`, authorization: "Bearer " + d.access_token } }).then((x) => x.json()).catch(() => ({}));
        const one = sh.shop_id ? sh : (sh.results || [])[0];
        if (!one || !one.shop_id) throw new Error("That Etsy account doesn’t have a shop yet.");
        account = String(one.shop_id); label = one.shop_name || "Etsy shop";
      } else {
        const realm = str(qs.get("realmId"), 40); if (!/^\d{1,30}$/.test(realm)) throw new Error("QuickBooks didn’t say which company.");
        const r = await fetch(qboTokenUrl(env), { method: "POST", headers: { authorization: qboBasic(env), "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: qsBody({ grant_type: "authorization_code", code, redirect_uri: connRedirect(env, req.url, "quickbooks") }) });
        const d = await r.json().catch(() => ({})); if (!r.ok || !d.access_token) throw new Error("QuickBooks didn’t give access.");
        account = realm; tokens = { access: d.access_token, refresh: d.refresh_token, expires: now() + (d.expires_in || 3600) * 1000, refreshed: now() };
        label = "QuickBooks company";
      }
      const taken = await env.DB.prepare("SELECT shop_id FROM connections WHERE provider = ? AND account = ? AND shop_id != ?").bind(prov, account, st.shop_id).first();
      if (taken) return back(false, `That ${PROVIDERS[prov].name} account is already connected to another Inkasaurus store.`);
      const sealed = await seal(env, JSON.stringify(tokens)), t = now();
      await env.DB.prepare(`INSERT INTO connections (id, shop_id, provider, account, label, tokens, settings, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '{}', 'ok', ?, ?)
        ON CONFLICT (shop_id, provider) DO UPDATE SET account = excluded.account, label = excluded.label, tokens = excluded.tokens, status = 'ok', last_error = NULL, updated_at = excluded.updated_at`).bind(crypto.randomUUID(), st.shop_id, prov, account, label, sealed, t, t).run();
      const c = await connRow(env, st.shop_id, prov);
      if (prov === "shopify") later((async () => { try { const d = await shopifyGql(env, c, "{ shop { name } }"); await env.DB.prepare("UPDATE connections SET label = ? WHERE id = ?").bind(str(d.shop.name, 120) || account, c.id).run(); } catch (e) {} await shopifyHooks(env, c, req.url); try { await shopifySync(env, c, 14); } catch (e) { await connNote(env, c, e); } })());
      if (prov === "etsy") later(etsySync(env, c, 14).catch((e) => connNote(env, c, e)));
      if (prov === "quickbooks") later((async () => { try { const d = await qbo(env, c, "GET", `/companyinfo/${account}`); await env.DB.prepare("UPDATE connections SET label = ? WHERE id = ?").bind(str(d.CompanyInfo.CompanyName, 120) || label, c.id).run(); await qboSetup(env, c); } catch (e) { await connNote(env, c, e); } })());
      return back(true);
    } catch (e) { console.error("connect", prov, e.message); return back(false, e.message || "Something went wrong. Try again."); }
  }
  if (path === "/api/hooks/shopify" && method === "POST") {
    const body = await req.text();
    if (!(await shopifyHmacOk(env, body, req.headers.get("x-shopify-hmac-sha256")))) return new Response("bad signature", { status: 401 });
    const topic = req.headers.get("x-shopify-topic") || "", domain = req.headers.get("x-shopify-shop-domain") || "";
    let d = {}; try { d = JSON.parse(body); } catch (e) {}
    const row = okShopDomain(domain) ? await env.DB.prepare("SELECT shop_id FROM connections WHERE provider = 'shopify' AND account = ?").bind(domain).first() : null;
    if (topic === "customers/data_request") return json({ ok: true });
    if (!row) return json({ ok: true });
    if (topic === "app/uninstalled" || topic === "shop/redact") { await env.DB.prepare("DELETE FROM connections WHERE shop_id = ? AND provider = 'shopify'").bind(row.shop_id).run(); return json({ ok: true }); }
    if (topic === "customers/redact") {
      const ids = (d.orders_to_redact || []).map(String);
      for (const id of ids.slice(0, 200)) {
        const o = await env.DB.prepare("SELECT customer_id FROM orders WHERE shop_id = ? AND source = 'shopify' AND source_id = ?").bind(row.shop_id, id).first();
        if (o) await env.DB.batch([env.DB.prepare("UPDATE orders SET ship_address = NULL, notes = 'Shopify order (customer details removed at the customer’s request)' WHERE shop_id = ? AND source = 'shopify' AND source_id = ?").bind(row.shop_id, id), env.DB.prepare("UPDATE customers SET name = 'Removed', phone = '', email = 'removed-' || id || '@orders.inkasaurus.invalid' WHERE id = ?").bind(o.customer_id)]);
      }
      return json({ ok: true });
    }
    const c = await connRow(env, row.shop_id, "shopify");
    if (topic === "orders/paid" && c.settings.import) later(importOrder(env, c, "shopify", shopifyOrderIn(d)).catch((e) => console.error("shopify import", e.message)));
    if (topic === "orders/cancelled") later(env.DB.prepare("UPDATE orders SET status = 'canceled', updated_at = ? WHERE shop_id = ? AND source = 'shopify' AND source_id = ? AND status NOT IN ('shipped', 'canceled')").bind(now(), row.shop_id, String(d.id)).run());
    return json({ ok: true });
  }

  /* ---------- connections: the shop's own settings ---------- */
  if (path.startsWith("/api/connections") || /^\/api\/products\/[a-f0-9-]{36}\/publish$/.test(path) || /^\/api\/orders\/[a-f0-9-]{36}\/quickbooks$/.test(path)) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sfC = await shopForUser(env, u), shop = sfC.shop;
    if (!shop) return fail("Set up your store first.", 404);
    const owner = sfC.role === "owner";
    const planOk = (p) => PROVIDERS[p].plan === "starter" || growthOn(shop);
    if (path === "/api/connections" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT provider, account, label, settings, status, last_error, last_sync_at, created_at FROM connections WHERE shop_id = ?").bind(shop.id).all();
      const sup = await env.DB.prepare("SELECT supplier, account FROM supplier_accounts WHERE shop_id = ?").bind(shop.id).all().catch(() => ({ results: [] }));
      const { results: ls } = await env.DB.prepare("SELECT product_id, provider, url FROM listings WHERE shop_id = ?").bind(shop.id).all();
      return json({ connections: Object.fromEntries(Object.keys(PROVIDERS).map((k) => { const r = results.find((x) => x.provider === k); return [k, { name: PROVIDERS[k].name, ready: PROVIDERS[k].ready(env), plan_ok: planOk(k), connected: !!r, ...(r ? { account: r.account, label: r.label, status: r.status, error: r.last_error, last_sync_at: r.last_sync_at, connected_at: r.created_at, settings: { ...CONN_DEFAULTS[k], ...JSON.parse(r.settings || "{}"), items: undefined, taxonomy: undefined, shipping_profile: undefined, readiness: undefined } } : {}) }]; })),
        stripe: { connected: !!shop.stripe_account, on: !!shop.payments_on }, suppliers: (sup.results || []).map((x) => x.supplier), listings: ls, owner });
    }
    if (!owner) return ownerOnly();
    let mm;
    if ((mm = path.match(/^\/api\/connections\/(shopify|etsy|quickbooks)\/start$/)) && method === "POST") {
      const prov = mm[1];
      if (!PROVIDERS[prov].ready(env)) return fail(`${PROVIDERS[prov].name} isn’t set up for Inkasaurus yet. Check back soon.`, 503);
      if (!planOk(prov)) return fail(`${PROVIDERS[prov].name} comes with the Growth and Pro plans. Upgrade under Billing.`, 402);
      if (await limited(env, "connstart:" + shop.id, 20, 60)) return fail("Too many tries. Wait a few minutes.", 429);
      const b = (await readJson(req)) || {}, state = b64url(crypto.getRandomValues(new Uint8Array(24)));
      let extra = null, verifier = null, url;
      if (prov === "shopify") {
        let d = str(b.shop, 120).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        if (d && !d.includes(".")) d += ".myshopify.com";
        if (!okShopDomain(d)) return fail("Enter your Shopify store address, like yourstore.myshopify.com. You’ll find it in Shopify under Settings, then Domains.");
        extra = d;
        url = `${env.SHOPIFY_AUTH_OVERRIDE ? env.SHOPIFY_AUTH_OVERRIDE.replace("{shop}", d) : "https://" + d}/admin/oauth/authorize?` + qsBody({ client_id: env.SHOPIFY_CLIENT_ID, scope: SHOPIFY_SCOPES, redirect_uri: connRedirect(env, req.url, "shopify"), state });
      } else if (prov === "etsy") {
        const pk = await pkce(); verifier = pk.verifier;
        url = (env.ETSY_AUTH_URL || "https://www.etsy.com/oauth/connect") + "?" + qsBody({ response_type: "code", client_id: env.ETSY_KEYSTRING, redirect_uri: connRedirect(env, req.url, "etsy"), scope: ETSY_SCOPES, state, code_challenge: pk.challenge, code_challenge_method: "S256" });
      } else url = (env.QBO_AUTH_URL || "https://appcenter.intuit.com/connect/oauth2") + "?" + qsBody({ client_id: env.QBO_CLIENT_ID, response_type: "code", scope: "com.intuit.quickbooks.accounting", redirect_uri: connRedirect(env, req.url, "quickbooks"), state });
      await env.DB.batch([env.DB.prepare("DELETE FROM conn_states WHERE created_at < ?").bind(now() - 3600000), env.DB.prepare("INSERT INTO conn_states (state, shop_id, provider, verifier, extra, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(state, shop.id, prov, verifier, extra, now())]);
      return json({ url });
    }
    if ((mm = path.match(/^\/api\/connections\/(shopify|etsy|quickbooks)$/))) {
      const c = await connRow(env, shop.id, mm[1]); if (!c) return fail("Not connected.", 404);
      if (method === "DELETE") {
        if (mm[1] === "quickbooks" && c.tokens.refresh) later(fetch(env.QBO_REVOKE_URL || "https://developer.api.intuit.com/v2/oauth2/tokens/revoke", { method: "POST", headers: { authorization: qboBasic(env), "content-type": "application/json", accept: "application/json" }, body: JSON.stringify({ token: c.tokens.refresh }) }).catch(() => {}));
        await env.DB.prepare("DELETE FROM connections WHERE id = ?").bind(c.id).run();
        return json({ ok: true });
      }
      if (method === "PATCH") {
        const b = (await readJson(req)) || {}, st = c.settings;
        for (const k of Object.keys(CONN_DEFAULTS[mm[1]])) if (typeof b[k] === "boolean") st[k] = b[k];
        await env.DB.prepare("UPDATE connections SET settings = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(st), now(), c.id).run();
        return json({ ok: true });
      }
    }
    if ((mm = path.match(/^\/api\/connections\/(shopify|etsy)\/sync$/)) && method === "POST") {
      if (await limited(env, "connsync:" + shop.id, 12, 60)) return fail("You just checked. Try again in a few minutes.", 429);
      const c = await connRow(env, shop.id, mm[1]); if (!c) return fail("Not connected.", 404);
      try { const n = mm[1] === "shopify" ? await shopifySync(env, c, 30) : await etsySync(env, c, 30); await env.DB.prepare("UPDATE connections SET last_sync_at = ?, status = 'ok', last_error = NULL WHERE id = ?").bind(now(), c.id).run(); return json({ added: n }); }
      catch (e) { await connNote(env, c, e); return fail(e.message, 502); }
    }
    if ((mm = path.match(/^\/api\/products\/([a-f0-9-]{36})\/publish$/)) && method === "POST") {
      const b = (await readJson(req)) || {}, prov = b.to;
      if (!["shopify", "etsy"].includes(prov)) return fail("Choose Shopify or Etsy.");
      const c = await connRow(env, shop.id, prov); if (!c) return fail(`Connect ${PROVIDERS[prov].name} first.`, 404);
      const p = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND shop_id = ?").bind(mm[1], shop.id).first(); if (!p) return fail("Product not found.", 404);
      if (await limited(env, "publish:" + shop.id, 60, 60)) return fail("Too many at once. Try again in a few minutes.", 429);
      const origin = connBase(env, req.url);
      const images = (Array.isArray(b.images) ? b.images : []).map((x) => String(x)).filter((x) => /^\/api\/files\/[a-f0-9-]{36}$/.test(x) || SS_IMG.test(x)).slice(0, 10).map((x) => x.startsWith("/") ? origin + x : x);
      try {
        const r = prov === "shopify" ? await shopifyPublish(env, c, p, images) : await etsyPublish(env, c, p, images);
        await env.DB.prepare(`INSERT INTO listings (product_id, provider, shop_id, external_id, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (product_id, provider) DO UPDATE SET external_id = excluded.external_id, url = excluded.url, updated_at = excluded.updated_at`).bind(p.id, prov, shop.id, r.id, r.url, now(), now()).run();
        return json({ ok: true, url: r.url, draft: prov === "etsy" || !c.settings.live });
      } catch (e) { if (e.reconnect) await connNote(env, c, e); return fail(e.message, 502); }
    }
    if ((mm = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/quickbooks$/)) && method === "POST") {
      const r = await qboPushOrder(env, shop.id, mm[1]);
      return r.error ? fail(r.error, 502) : json(r);
    }
    return fail("Not found.", 404);
  }

  if (path.startsWith("/api/suppliers") || path.startsWith("/api/payments")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sfS = await shopForUser(env, u), shop = sfS.shop;
    if (!shop) return fail("Set up your store first.", 404);
    if (sfS.role !== "owner" && method !== "GET") return ownerOnly();
    const origin = new URL(req.url).origin;

    if (path === "/api/suppliers" && method === "GET") {
      const row = await env.DB.prepare("SELECT account, connected_at FROM supplier_accounts WHERE shop_id = ? AND supplier = 'ss'").bind(shop.id).first();
      return json({ ss: row ? { connected: true, account: row.account, connected_at: row.connected_at } : { connected: false }, ready: !!env.APP_KEY });
    }
    if (path === "/api/suppliers/ss" && method === "POST") {
      if (!env.APP_KEY) return fail("Supplier connections are still being set up for Inkasaurus. Try again soon.", 503);
      if (await limited(env, "ssconnect:" + shop.id, 10, 60)) return fail("Too many tries. Wait an hour and try again.", 429);
      const b = await readJson(req); if (!b) return fail("Bad request.");
      const account = str(b.account, 20).replace(/\s/g, ""), key = str(b.key, 100);
      if (!/^[A-Za-z0-9-]{3,20}$/.test(account)) return fail("Enter your S&S account number.");
      if (!/^[A-Za-z0-9-]{8,100}$/.test(key)) return fail("Enter your S&S API key.");
      let r;
      try { r = await ssFetch(env, account, key, "/v2/styles/?styleid=39&fields=StyleID"); } catch (e) { return fail("We couldn’t reach S&S Activewear right now. Try again in a few minutes.", 502); }
      if (r.status === 401 || r.status === 403) return fail("S&S didn’t accept that account number and API key. Check both on your S&S My Account page.", 400);
      if (!r.ok) return fail("S&S Activewear answered with an error. Try again in a few minutes.", 502);
      await env.DB.prepare("INSERT INTO supplier_accounts (shop_id, supplier, account, key_enc, connected_at) VALUES (?, 'ss', ?, ?, ?) ON CONFLICT(shop_id, supplier) DO UPDATE SET account = excluded.account, key_enc = excluded.key_enc, connected_at = excluded.connected_at")
        .bind(shop.id, account, await seal(env, key), now()).run();
      return json({ ok: true });
    }
    if (path === "/api/suppliers/ss" && method === "DELETE") {
      await env.DB.prepare("DELETE FROM supplier_accounts WHERE shop_id = ? AND supplier = 'ss'").bind(shop.id).run();
      return json({ ok: true });
    }
    if (path === "/api/suppliers/ss/search" && method === "GET") {
      const q = str(new URL(req.url).searchParams.get("q"), 60);
      if (q.length < 2) return json({ styles: [] });
      const c = await ssCreds(env, shop.id); if (!c) return fail("Connect S&S Activewear first.", 400);
      let r; try { r = await ssFetch(env, c.account, c.key, "/v2/styles?search=" + encodeURIComponent(q) + "&fields=StyleID,BrandName,StyleName,Title,StyleImage,BaseCategory"); } catch (e) { return fail("We couldn’t reach S&S Activewear right now.", 502); }
      if (r.status === 404) return json({ styles: [] });
      if (!r.ok) return fail(r.status === 401 ? "S&S no longer accepts your saved key. Reconnect it under Suppliers." : "S&S Activewear answered with an error.", 502);
      const list = await r.json();
      return json({ styles: (Array.isArray(list) ? list : []).slice(0, 48).map((x) => ({ id: pick(x, "styleID", "StyleID"), brand: pick(x, "brandName", "BrandName") || "", style: pick(x, "styleName", "StyleName") || "", title: pick(x, "title", "Title") || "", category: pick(x, "baseCategory", "BaseCategory") || "", img: ssImage(pick(x, "styleImage", "StyleImage")) })) });
    }
    if ((m = path.match(/^\/api\/suppliers\/ss\/style\/(\d{1,9})$/)) && method === "GET") {
      const c = await ssCreds(env, shop.id); if (!c) return fail("Connect S&S Activewear first.", 400);
      let r, sr;
      try {
        [r, sr] = await Promise.all([
          ssFetch(env, c.account, c.key, "/v2/products/?styleid=" + m[1] + "&fields=ColorName,Color1,ColorFrontImage,SizeName,SizeOrder,Qty,CustomerPrice,PiecePrice"),
          ssFetch(env, c.account, c.key, "/v2/styles/?styleid=" + m[1] + "&fields=StyleID,BrandName,StyleName,Title")
        ]);
      } catch (e) { return fail("We couldn’t reach S&S Activewear right now.", 502); }
      if (!r.ok) return fail("S&S Activewear answered with an error.", 502);
      const skus = await r.json(), st = sr.ok ? ((await sr.json())[0] || {}) : {};
      const colors = new Map();
      for (const x of Array.isArray(skus) ? skus : []) {
        const name = pick(x, "colorName", "ColorName"); if (!name) continue;
        if (!colors.has(name)) colors.set(name, { name, hex: /^#?[0-9a-f]{6}$/i.test(pick(x, "color1", "Color1") || "") ? "#" + String(pick(x, "color1", "Color1")).replace("#", "").toLowerCase() : "#dddddd", img: ssImage(pick(x, "colorFrontImage", "ColorFrontImage")), sizes: [], stock: 0, cost: null });
        const col = colors.get(name), size = pick(x, "sizeName", "SizeName"), q = Number(pick(x, "qty", "Qty")) || 0, cost = Number(pick(x, "customerPrice", "CustomerPrice", "piecePrice", "PiecePrice")) || null;
        if (size && !col.sizes.some((z) => z.name === size)) col.sizes.push({ name: size, order: pick(x, "sizeOrder", "SizeOrder") || "", qty: q });
        col.stock += q; if (cost && (!col.cost || cost < col.cost)) col.cost = cost;
      }
      const out = [...colors.values()].map((c2) => ({ ...c2, sizes: c2.sizes.sort((a, b) => String(a.order).localeCompare(String(b.order))).map((z) => ({ name: z.name, qty: z.qty })) }));
      return json({ style: { id: +m[1], brand: pick(st, "brandName", "BrandName") || "", style: pick(st, "styleName", "StyleName") || "", title: pick(st, "title", "Title") || "" }, colors: out.slice(0, 80) });
    }

    if (path === "/api/payments" && method === "GET") {
      const out = { available: !!env.STRIPE_SECRET_KEY, connected: !!shop.stripe_account, on: !!shop.payments_on };
      if (shop.stripe_account && env.STRIPE_SECRET_KEY) {
        try {
          const st = await cardStatus(env, shop.stripe_account);
          out.on = st.on; out.status = st.status;
          if (out.on !== !!shop.payments_on) await env.DB.prepare("UPDATE shops SET payments_on = ? WHERE id = ?").bind(out.on ? 1 : 0, shop.id).run();
        } catch (e) { out.error = "We couldn’t check your Stripe account just now."; }
      }
      return json(out);
    }
    if (path === "/api/payments/connect" && method === "POST") {
      if (!env.STRIPE_SECRET_KEY) return fail("Card payments are still being set up for Inkasaurus. Check back soon.", 503);
      try {
        let acct = shop.stripe_account;
        if (!acct) {
          const a = await stripeV2(env, "POST", "/v2/core/accounts", {
            display_name: shop.name, contact_email: u.email, identity: { country: "US" }, dashboard: "full",
            defaults: { responsibilities: { fees_collector: "stripe", losses_collector: "stripe" } },
            configuration: { merchant: { capabilities: { card_payments: { requested: true } } } },
            metadata: { shop_id: shop.id }
          });
          acct = a.id;
          await env.DB.prepare("UPDATE shops SET stripe_account = ? WHERE id = ?").bind(acct, shop.id).run();
        }
        const link = await stripeV2(env, "POST", "/v2/core/account_links", {
          account: acct,
          use_case: { type: "account_onboarding", account_onboarding: { refresh_url: origin + "/dashboard?payments=retry", return_url: origin + "/dashboard?payments=back" } }
        });
        return json({ url: link.url });
      } catch (e) { console.error("connect", e.message); return fail("Stripe couldn’t start the setup: " + e.message, 502); }
    }
  }

  /* ---------- shop owner: builder layout and uploads ---------- */
  if (path === "/api/layout" || path === "/api/layout/publish" || (path === "/api/files" && method === "POST")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const shop = (await shopForUser(env, u)).shop;
    if (!shop) return fail("Set up your store first.", 404);
    if (path === "/api/files") {
      if (await limited(env, "upload:" + u.id, 60, 60)) return fail("Too many uploads. Try again in an hour.", 429);
      const b = await readJson(req); if (!b) return fail("Bad request.");
      const f = await saveArt(env, shop.id, b.data); if (f.error) return fail(f.error);
      return json({ url: "/api/files/" + f.id });
    }
    if (path === "/api/layout" && method === "GET") return json({ draft: parseLayout(shop.layout_draft), published: parseLayout(shop.layout) });
    if (path === "/api/layout" && method === "PUT") {
      const b = await readJson(req); const c = cleanLayout(b); if (c.error) return fail(c.error);
      await env.DB.prepare("UPDATE shops SET layout_draft = ?, updated_at = ? WHERE id = ?").bind(c.json, now(), shop.id).run();
      return json({ ok: true, saved_at: now() });
    }
    if (path === "/api/layout/publish" && method === "POST") {
      const b = await readJson(req);
      let j = shop.layout_draft;
      if (b && b.blocks) { const c = cleanLayout(b); if (c.error) return fail(c.error); j = c.json; }
      if (!j) return fail("Nothing to publish yet.");
      await env.DB.prepare("UPDATE shops SET layout = ?, layout_draft = ?, updated_at = ? WHERE id = ?").bind(j, j, now(), shop.id).run();
      return json({ ok: true, published_at: now() });
    }
  }

  if (path === "/api/account" && method === "DELETE") {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    if (await limited(env, "delete:" + u.id, 5, 15)) return fail("Too many tries. Wait 15 minutes and try again.", 429);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const row = await env.DB.prepare("SELECT password_hash, password_salt FROM users WHERE id = ?").bind(u.id).first();
    const check = await hashPassword(String(b.password || "").slice(0, 200), row.password_salt);
    if (!safeEqual(check.hash, row.password_hash)) return fail("That password isn’t right.", 401);
    const shop = await env.DB.prepare("SELECT id, stripe_sub, domain_id FROM shops WHERE owner_id = ?").bind(u.id).first();
    await env.DB.prepare("DELETE FROM shop_members WHERE user_id = ?").bind(u.id).run();
    if (shop && shop.domain_id && env.CF_SAAS_TOKEN) { try { await cfApi(env, "DELETE", `/zones/${await zoneId(env)}/custom_hostnames/${shop.domain_id}`); } catch (e) { console.error("domain on delete", e.message); } }
    if (shop && shop.stripe_sub && env.STRIPE_SECRET_KEY) {
      try { await stripe(env, "DELETE", "/v1/subscriptions/" + shop.stripe_sub); }
      catch (e) { console.error("cancel on delete", e.message); return fail("We couldn’t cancel your plan with Stripe, so nothing was deleted. Try again, or email hello@inkasaurus.com.", 502); }
    }
    const q = [];
    if (shop) q.push(
      env.DB.prepare("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shop_id = ?)").bind(shop.id),
      env.DB.prepare("DELETE FROM payments WHERE order_id IN (SELECT id FROM orders WHERE shop_id = ?)").bind(shop.id),
      env.DB.prepare("DELETE FROM orders WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM customers WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM subscribers WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM products WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM supplier_accounts WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM coupons WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM team_stores WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM quotes WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM automations WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM batches WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM order_expenses WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM carts WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM mail_optout WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM tasks WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM commission_rates WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM texts WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM proofs WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM shop_members WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM jobs WHERE brand_shop_id = ? OR partner_shop_id = ?").bind(shop.id, shop.id),
      env.DB.prepare("DELETE FROM files WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM shops WHERE id = ?").bind(shop.id));
    q.push(
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id));
    await env.DB.batch(q);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", req, 0) });
  }

  /* ---------- print partner network ---------- */
  if (path === "/api/partners" || path === "/api/partner-profile" || path.startsWith("/api/jobs") || /^\/api\/orders\/[a-f0-9-]{36}\/send$/.test(path)) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop;
    if (!shop) return fail("Set up your store first.", 404);
    const origin = new URL(req.url).origin;
    if (path === "/api/partner-profile") {
      if (method === "PUT") {
        if (sf.role !== "owner") return ownerOnly();
        const b = await readJson(req); if (!b) return fail("Bad request.");
        const p = cleanPartner(b);
        if (p.on && (!p.city || !/^[A-Z]{2}$/.test(p.state))) return fail("Add your city and 2-letter state so brands know where you are.");
        if (p.on && !p.methods.length) return fail("Pick at least one printing method.");
        await env.DB.prepare("UPDATE shops SET partner = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(p), now(), shop.id).run();
        shop.partner = JSON.stringify(p);
      }
      let p = {}; try { p = JSON.parse(shop.partner || "{}") || {}; } catch (e) {}
      return json({ profile: { on: !!p.on, city: p.city || "", state: p.state || "", methods: p.methods || [], turnaround: p.turnaround || 10, min_qty: p.min_qty || 12, about: p.about || "" }, methods: PRINT_METHODS });
    }
    if (path === "/api/partners" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, name, partner, status, trial_ends_at FROM shops WHERE partner LIKE '%\"on\":true%' AND id <> ? LIMIT 500").bind(shop.id).all();
      const list = results.filter(shopOpen).map((x) => { const p = partnerProfile(x); return p ? partnerCard(x, p) : null; }).filter(Boolean);
      return json({ partners: list });
    }
    if ((m = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/send$/)) && method === "POST") {
      const o = await env.DB.prepare("SELECT id, number FROM orders WHERE id = ? AND shop_id = ?").bind(m[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (await limited(env, "jobsend:" + shop.id, 60, 60)) return fail("Too many requests. Try again in an hour.", 429);
      const b = await readJson(req); if (!b) return fail("Bad request.");
      const partner = await env.DB.prepare("SELECT s.id, s.name, s.partner, s.status, s.trial_ends_at, u.email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.id = ?").bind(str(b.partner_id, 36)).first();
      if (!partner || partner.id === shop.id || !partnerProfile(partner) || !shopOpen(partner)) return fail("That print shop isn’t taking work right now.");
      const open = await env.DB.prepare(`SELECT id FROM jobs WHERE order_id = ? AND status IN (${JOB_OPEN.map(() => "?").join(",")})`).bind(o.id, ...JOB_OPEN).first();
      if (open) return fail("This order is already with a print shop. Cancel that job first.", 409);
      const id = crypto.randomUUID(), t = now();
      await env.DB.prepare("INSERT INTO jobs (id, order_id, brand_shop_id, partner_shop_id, status, note, created_at, updated_at) VALUES (?, ?, ?, ?, 'requested', ?, ?, ?)").bind(id, o.id, shop.id, partner.id, str(b.note, 1000), t, t).run();
      later(sendMail(env, { to: partner.email, replyTo: u.email, subject: `New print job from ${shop.name}`, text: `${shop.name} sent you a print job (their order #${o.number}).${b.note ? "\n\nTheir note:\n" + str(b.note, 1000) : ""}\n\nSee the sizes, artwork and ship-to address, and send your price:\n${origin}/dashboard?v=production` }));
      return json({ ok: true, job_id: id });
    }
    if (path === "/api/jobs" && method === "GET") {
      const side = new URL(req.url).searchParams.get("side") === "partner" ? "partner" : "brand";
      const { results } = await env.DB.prepare(`SELECT * FROM jobs WHERE ${side === "partner" ? "partner_shop_id" : "brand_shop_id"} = ? ORDER BY updated_at DESC LIMIT 200`).bind(shop.id).all();
      const out = [];
      for (const j of results) {
        const o = await env.DB.prepare("SELECT number FROM orders WHERE id = ?").bind(j.order_id).first();
        const other = await env.DB.prepare("SELECT name FROM shops WHERE id = ?").bind(side === "partner" ? j.brand_shop_id : j.partner_shop_id).first();
        const pcs = await env.DB.prepare("SELECT COALESCE(SUM(qty), 0) AS n FROM order_items WHERE order_id = ?").bind(j.order_id).first();
        out.push({ id: j.id, status: j.status, quote_cents: j.quote_cents, updated_at: j.updated_at, order_number: o ? o.number : null, other: other ? other.name : "", pieces: pcs.n, order_id: side === "brand" ? j.order_id : undefined });
      }
      return json({ jobs: out, side });
    }
    if ((m = path.match(/^\/api\/jobs\/([a-f0-9-]{36})$/))) {
      const j = await env.DB.prepare("SELECT * FROM jobs WHERE id = ? AND (brand_shop_id = ? OR partner_shop_id = ?)").bind(m[1], shop.id, shop.id).first();
      if (!j) return fail("Job not found.", 404);
      const side = j.partner_shop_id === shop.id ? "partner" : "brand";
      if (method === "GET") return json({ job: await jobView(env, j, side) });
      if (method === "PATCH") {
        const b = await readJson(req); if (!b) return fail("Bad request.");
        const a = b.action, t = now();
        const otherId = side === "partner" ? j.brand_shop_id : j.partner_shop_id;
        const other = await env.DB.prepare("SELECT s.name, u.email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.id = ?").bind(otherId).first();
        const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email AS cemail FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ?").bind(j.order_id).first();
        const notify = (subject, text) => later(sendMail(env, { to: other.email, replyTo: u.email, subject, text: `${text}\n\nOpen it: ${origin}/dashboard?v=production` }));
        const allowed = {
          partner: { quote: ["requested", "quoted"], decline: ["requested", "quoted"], printing: ["accepted"], shipped: ["accepted", "printing"] },
          brand: { accept: ["quoted"], cancel: ["requested", "quoted", "accepted"] }
        }[side];
        if (!allowed[a]) return fail("You can’t do that on this job.", 403);
        if (!allowed[a].includes(j.status)) return fail("This job has moved on. Refresh to see where it is.", 409);
        if (a === "quote") {
          const cents = intIn(b.quote_cents, 0, 100000000, -1);
          if (!(cents >= 100)) return fail("Enter your price for the whole job.");
          await env.DB.prepare("UPDATE jobs SET status = 'quoted', quote_cents = ?, quote_note = ?, updated_at = ? WHERE id = ?").bind(cents, str(b.quote_note, 1000), t, j.id).run();
          notify(`${shop.name} priced your job: ${usd(cents)}`, `${shop.name} can print your order #${o.number} for ${usd(cents)}.${b.quote_note ? "\n\nTheir note:\n" + str(b.quote_note, 1000) : ""}\n\nAccept the price to get it on their schedule.`);
        } else if (a === "decline") {
          await env.DB.prepare("UPDATE jobs SET status = 'declined', quote_note = CASE WHEN ? <> '' THEN ? ELSE quote_note END, updated_at = ? WHERE id = ?").bind(str(b.quote_note, 1000), str(b.quote_note, 1000), t, j.id).run();
          notify(`${shop.name} can’t take your job`, `${shop.name} declined the print job for your order #${o.number}.${b.quote_note ? "\n\nTheir note:\n" + str(b.quote_note, 1000) : ""}\n\nYou can send it to another print shop from the order.`);
        } else if (a === "accept") {
          await env.DB.prepare("UPDATE jobs SET status = 'accepted', updated_at = ? WHERE id = ?").bind(t, j.id).run();
          notify(`${shop.name} accepted your price`, `${shop.name} accepted your price of ${usd(j.quote_cents)} for their order #${o.number}. It’s ready to go on your schedule. Settle payment with them directly.`);
        } else if (a === "cancel") {
          await env.DB.prepare("UPDATE jobs SET status = 'canceled', updated_at = ? WHERE id = ?").bind(t, j.id).run();
          notify(`${shop.name} canceled a print job`, `${shop.name} canceled the print job for their order #${o.number}.`);
        } else if (a === "printing") {
          await env.DB.batch([env.DB.prepare("UPDATE jobs SET status = 'printing', updated_at = ? WHERE id = ?").bind(t, j.id),
            env.DB.prepare("UPDATE orders SET status = 'printing', updated_at = ? WHERE id = ? AND status NOT IN ('shipped', 'canceled')").bind(t, o.id)]);
          notify(`Your order #${o.number} is printing`, `${shop.name} started printing your order #${o.number}.`);
        } else if (a === "shipped") {
          const tn = str(b.tracking, 60).replace(/\s+/g, ""), carrier = ["usps", "ups", "fedex", "dhl", "other"].includes(b.carrier) ? b.carrier : "other";
          if (tn && !/^[A-Za-z0-9-]{4,60}$/.test(tn)) return fail("That tracking number doesn’t look right.");
          await env.DB.batch([env.DB.prepare("UPDATE jobs SET status = 'shipped', tracking_number = ?, carrier = ?, updated_at = ? WHERE id = ?").bind(tn || null, tn ? carrier : null, t, j.id),
            env.DB.prepare("UPDATE orders SET status = 'shipped', tracking_number = COALESCE(?, tracking_number), carrier = COALESCE(?, carrier), updated_at = ? WHERE id = ?").bind(tn || null, tn ? carrier : null, t, o.id)]);
          notify(`Your order #${o.number} shipped`, `${shop.name} shipped your order #${o.number}.${tn ? `\n\nTracking (${carrier.toUpperCase()}): ${tn}` : ""} Your customer was emailed their tracking page.`);
          if (o.status !== "shipped") {
            const brand = await env.DB.prepare("SELECT s.name, s.plan, s.status, s.trial_ends_at, u.email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.id = ?").bind(j.brand_shop_id).first();
            later(textOrder(env, j.brand_shop_id, o.id, `Your order #${o.number} has shipped!${tn ? ` Tracking: ${tn}.` : ""}`));
            later(runAutomations(env, j.brand_shop_id, o.id, "status:shipped"));
            later(sendMail(env, { to: o.cemail, replyTo: brand.email, fromName: shopSender(brand), subject: `Your order #${o.number} from ${brand.name} has shipped`, text: `Hi ${o.customer},\n\nGood news: your order #${o.number} from ${brand.name} is on its way.${tn ? `\n\nTracking number (${carrier.toUpperCase()}): ${tn}` : ""}${o.track_token ? `\n\nFollow your order here:\n${origin}/track/${o.track_token}` : ""}\n\nQuestions? Just reply to this email.` }));
          }
        }
        const nj = await env.DB.prepare("SELECT * FROM jobs WHERE id = ?").bind(j.id).first();
        return json({ job: await jobView(env, nj, side) });
      }
    }
  }

  /* ---------- shop owner: custom domain ---------- */
  if (path === "/api/domain") {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop;
    if (!shop) return fail("Set up your store first.", 404);
    const view = (extra) => ({ available: !!env.CF_SAAS_TOKEN, allowed: domainAllowed(shop), domain: shop.domain || null, status: shop.domain_status || null, target: STORE_TARGET, ...extra });
    if (method === "GET") {
      let errors = [];
      if (shop.domain_id && env.CF_SAAS_TOKEN) {
        try {
          const st = hostnameState(await cfApi(env, "GET", `/zones/${await zoneId(env)}/custom_hostnames/${shop.domain_id}`));
          errors = st.errors;
          if (st.status !== shop.domain_status) { await env.DB.prepare("UPDATE shops SET domain_status = ? WHERE id = ?").bind(st.status, shop.id).run(); shop.domain_status = st.status; }
        } catch (e) { console.error("domain check", e.message); }
      }
      return json(view({ errors }));
    }
    if (sf.role !== "owner") return ownerOnly();
    if (!env.CF_SAAS_TOKEN) return fail("Custom domains are still being switched on for Inkasaurus. Check back soon.", 503);
    if (await limited(env, "domain:" + shop.id, 20, 60)) return fail("Too many changes. Try again in an hour.", 429);
    try {
      const z = await zoneId(env);
      if (method === "DELETE") {
        if (shop.domain_id) { try { await cfApi(env, "DELETE", `/zones/${z}/custom_hostnames/${shop.domain_id}`); } catch (e) { if (e.status !== 404) throw e; } }
        await env.DB.prepare("UPDATE shops SET domain = NULL, domain_id = NULL, domain_status = NULL WHERE id = ?").bind(shop.id).run();
        shop.domain = shop.domain_id = shop.domain_status = null;
        return json(view({}));
      }
      if (method === "POST") {
        if (!domainAllowed(shop)) return fail("Your own domain comes with the Growth and Pro plans. Switch plans under Billing to use it.", 402);
        const b = await readJson(req); const host = cleanHostname(b && b.domain);
        if (!host) return fail("Enter a web address with a subdomain, like shop.yourname.com.");
        const taken = await env.DB.prepare("SELECT id FROM shops WHERE domain = ? AND id <> ?").bind(host, shop.id).first();
        if (taken) return fail("That address is already connected to another store.", 409);
        if (shop.domain_id) { try { await cfApi(env, "DELETE", `/zones/${z}/custom_hostnames/${shop.domain_id}`); } catch (e) { if (e.status !== 404) console.error("old domain", e.message); } }
        const ch = await cfApi(env, "POST", `/zones/${z}/custom_hostnames`, { hostname: host, ssl: { method: "http", type: "dv", settings: { min_tls_version: "1.2" } } });
        const st = hostnameState(ch);
        await env.DB.prepare("UPDATE shops SET domain = ?, domain_id = ?, domain_status = ?, updated_at = ? WHERE id = ?").bind(host, ch.id, st.status, now(), shop.id).run();
        shop.domain = host; shop.domain_status = st.status;
        return json(view({ errors: st.errors }));
      }
    } catch (e) {
      console.error("domain", e.message);
      return fail(e.cf ? "Cloudflare said: " + e.message : "Something went wrong connecting the domain. Try again.", 502);
    }
  }

  /* ---------- staff: team list, invites and joining ---------- */
  if ((m = path.match(/^\/api\/invite\/([A-Za-z0-9_-]{20,60})(\/accept)?$/))) {
    if (await limited(env, "invite:" + ip, 60, 60)) return fail("Too many tries. Wait a few minutes.", 429);
    const inv = await env.DB.prepare("SELECT m.*, s.name AS shop_name FROM shop_members m JOIN shops s ON s.id = m.shop_id WHERE m.token_hash = ? AND m.user_id IS NULL").bind(await sha256(m[1])).first();
    if (!inv || inv.invited_at < Date.now() - INVITE_DAYS * 864e5) return fail("This invite has expired or was already used. Ask the shop owner for a new one.", 404);
    if (!m[2] && method === "GET") return json({ invite: { shop: inv.shop_name, email: inv.email } });
    if (m[2] && method === "POST") {
      const u = await currentUser(env, req);
      if (!u) return fail("Please log in first.", 401);
      if (u.email.toLowerCase() !== inv.email.toLowerCase()) return fail(`This invite is for ${inv.email}. Log in with that email to join.`, 403);
      const sf = await shopForUser(env, u);
      if (sf.shop) return fail(sf.role === "owner" ? "Your login already has its own shop. Use a different email to join this team." : "Your login is already on another shop’s team.", 409);
      await env.DB.prepare("UPDATE shop_members SET user_id = ?, token_hash = NULL, joined_at = ? WHERE id = ?").bind(u.id, now(), inv.id).run();
      return json({ ok: true });
    }
  }
  if (path === "/api/staff" || path.startsWith("/api/staff/")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop;
    if (!shop) return fail("Set up your store first.", 404);
    const owner = await env.DB.prepare("SELECT id, email FROM users WHERE id = ?").bind(shop.owner_id).first();
    const seats = PLAN_SEATS[shop.plan] || 3;
    if (path === "/api/staff" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, email, user_id, invited_at, joined_at FROM shop_members WHERE shop_id = ? ORDER BY invited_at").bind(shop.id).all();
      const cutoff = Date.now() - INVITE_DAYS * 864e5;
      return json({ role: sf.role, seats, used: await seatsUsed(env, shop.id), owner: owner.email, me: u.email,
        members: results.map((r) => ({ id: r.id, email: r.email, status: r.user_id ? "active" : r.invited_at > cutoff ? "invited" : "expired", invited_at: r.invited_at, joined_at: r.joined_at })) });
    }
    if (path === "/api/staff" && method === "POST") {
      if (sf.role !== "owner") return ownerOnly();
      if (await limited(env, "staffinv:" + shop.id, 30, 60)) return fail("Too many invites. Try again in an hour.", 429);
      const b = await readJson(req); const email = str(b && b.email, 254).toLowerCase();
      if (!emailOk(email)) return fail("Enter a valid email address.");
      if (email === owner.email.toLowerCase()) return fail("That’s your own email.");
      const ex = await env.DB.prepare("SELECT id, user_id FROM shop_members WHERE shop_id = ? AND email = ?").bind(shop.id, email).first();
      if (ex && ex.user_id) return fail("That person is already on your team.", 409);
      if (!ex && (await seatsUsed(env, shop.id)) >= seats) return fail(`Your ${PLAN_NAMES[shop.plan] || "Starter"} plan includes ${seats} seats, and they’re all taken. Remove someone or move to a bigger plan under Billing.`, 409);
      const token = b64url(crypto.getRandomValues(new Uint8Array(24)));
      if (ex) await env.DB.prepare("UPDATE shop_members SET token_hash = ?, invited_at = ? WHERE id = ?").bind(await sha256(token), now(), ex.id).run();
      else await env.DB.prepare("INSERT INTO shop_members (id, shop_id, email, token_hash, invited_at) VALUES (?, ?, ?, ?, ?)").bind(crypto.randomUUID(), shop.id, email, await sha256(token), now()).run();
      const link = `${new URL(req.url).origin}/join?t=${token}`;
      const sent = await sendMail(env, { to: email, replyTo: owner.email, subject: `Join ${shop.name} on Inkasaurus`, text: `Hi,\n\n${owner.email} invited you to help run ${shop.name} on Inkasaurus.\n\nAccept the invite here (the link works for ${INVITE_DAYS} days):\n${link}\n\nIf you weren’t expecting this, you can ignore it.` });
      return json({ ok: true, link, emailed: sent, mail_error: sent ? null : (env.RESEND_API_KEY ? env.__mailErr || "unknown" : "email isn't set up") });
    }
    if ((m = path.match(/^\/api\/staff\/([a-f0-9-]{36})$/)) && method === "DELETE") {
      const mem = await env.DB.prepare("SELECT id, user_id FROM shop_members WHERE id = ? AND shop_id = ?").bind(m[1], shop.id).first();
      if (!mem) return fail("Not found.", 404);
      if (sf.role !== "owner" && mem.user_id !== u.id) return ownerOnly();
      const q = [env.DB.prepare("DELETE FROM shop_members WHERE id = ?").bind(mem.id)];
      if (mem.user_id && mem.user_id !== u.id) q.push(env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(mem.user_id)); // removed by the owner: sign them out
      await env.DB.batch(q);
      return json({ ok: true });
    }
  }

  /* ---------- shop owner: products, orders, customers ---------- */
  /* ---------- text replies from customers (Twilio webhook) ---------- */
  if (path === "/api/sms/inbound" && method === "POST") {
    const params = Object.fromEntries(new URLSearchParams(await req.text()));
    if (!(await twilioSigOk(env, req, params))) return new Response("Forbidden", { status: 403 });
    const from = normPhone(params.From), body = str(params.Body, 1000);
    const xml = () => new Response("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response></Response>", { headers: { "content-type": "text/xml" } });
    if (!from || !body) return xml();
    const o = await env.DB.prepare("SELECT o.id, o.number, o.shop_id, c.name, s.name AS shop_name, u.email AS owner_email, s.contact_email FROM orders o JOIN customers c ON c.id = o.customer_id JOIN shops s ON s.id = o.shop_id JOIN users u ON u.id = s.owner_id WHERE o.sms_to = ? ORDER BY o.created_at DESC LIMIT 1").bind(from).first();
    if (!o) return xml();
    await env.DB.prepare("INSERT INTO texts (id, shop_id, order_id, phone, direction, body, status, created_at) VALUES (?, ?, ?, ?, 'in', ?, 'received', ?)").bind(crypto.randomUUID(), o.shop_id, o.id, from, body, now()).run();
    if (/^\s*(stop|stopall|unsubscribe|cancel|end|quit)\s*$/i.test(body)) {
      await env.DB.prepare("UPDATE orders SET sms_to = NULL WHERE sms_to = ?").bind(from).run();
    } else {
      later(sendMail(env, { to: o.contact_email || o.owner_email, subject: `Text from ${o.name} about order #${o.number}`, text: `${o.name} replied by text about order #${o.number}:\n\n"${body}"\n\nReply from the order page in your dashboard: ${"https://" + MAIN_HOST}/dashboard?v=orders` }));
    }
    return xml();
  }

  /* ---------- Pro tools: team stores, tasks, commissions, texting ---------- */
  if (/^\/api\/(teams|tasks|members|commissions|texting|quotes|calendar|carts|automations|batches)(\/|$)/.test(path) || /^\/api\/orders\/[a-f0-9-]{36}\/(text|rep|expenses)(\/[a-f0-9-]{36})?$/.test(path)) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const sf = await shopForUser(env, u), shop = sf.shop, owner = sf.role === "owner";
    if (!shop) return fail("Set up your store first.", 404);
    const pro = proOn(shop), needPro = (what) => fail(`${what} ${what.endsWith("s") ? "are" : "is"} part of the Pro plan.`, 403);
    const growth = growthOn(shop), needGrowth = (what) => fail(`${what} ${what.endsWith("s") ? "are" : "is"} part of the Growth and Pro plans.`, 403);
    const members = async () => {
      const { results } = await env.DB.prepare("SELECT u.id, u.name, u.email FROM users u WHERE u.id = ? UNION SELECT u.id, u.name, u.email FROM shop_members m JOIN users u ON u.id = m.user_id WHERE m.shop_id = ?").bind(shop.owner_id, shop.id).all();
      return results.map((r) => ({ id: r.id, name: r.name || r.email.split("@")[0], email: r.email, owner: r.id === shop.owner_id }));
    };
    const isMember = async (id) => !!id && (await members()).some((x) => x.id === id);
    const D = 864e5;

    if (path === "/api/members" && method === "GET") return json({ members: await members(), me: u.id, owner });

    // team stores
    if (path === "/api/teams" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT t.*, (SELECT COUNT(*) FROM orders o WHERE o.team_store_id = t.id AND o.status != 'canceled') AS orders, (SELECT COALESCE(SUM(total_cents),0) FROM orders o WHERE o.team_store_id = t.id AND o.status != 'canceled') AS sales FROM team_stores t WHERE t.shop_id = ? ORDER BY t.created_at DESC").bind(shop.id).all();
      const out = [];
      for (const t of results) out.push(teamView(t, { orders: t.orders, sales: t.sales, raised: await teamRaised(env, t), earned: await teamEarned(env, t) }));
      return json({ pro, teams: out });
    }
    let m2;
    if (path === "/api/teams" && method === "POST" || (m2 = path.match(/^\/api\/teams\/([a-f0-9-]{36})$/)) && (method === "PUT" || method === "DELETE")) {
      if (!pro) return needPro("Team stores");
      const cur = m2 ? await env.DB.prepare("SELECT * FROM team_stores WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first() : null;
      if (m2 && !cur) return fail("Team store not found.", 404);
      if (method === "DELETE") {
        await env.DB.batch([env.DB.prepare("UPDATE orders SET team_store_id = NULL WHERE team_store_id = ?").bind(cur.id), env.DB.prepare("DELETE FROM team_stores WHERE id = ?").bind(cur.id)]);
        return json({ ok: true });
      }
      const b = (await readJson(req)) || {};
      const name = str(b.name, 60); if (name.length < 2) return fail("Give the store a name, like Lincoln High Soccer.");
      const slug = slugify(b.slug || name); if (slug.length < 2) return fail("Give the store a link name using letters or numbers.");
      const { results: own } = await env.DB.prepare("SELECT id FROM products WHERE shop_id = ?").bind(shop.id).all();
      const valid = new Set(own.map((r) => r.id)), products = [...new Set((Array.isArray(b.products) ? b.products : []).filter((x) => valid.has(x)))].slice(0, 100);
      if (!products.length) return fail("Pick at least one product for this store.");
      const closes = b.closes_at ? Number(b.closes_at) : null;
      if (closes !== null && !(closes > 0)) return fail("Pick a valid closing date.");
      const code = str(b.code, 40); if (code && !/^[A-Za-z0-9-]{3,40}$/.test(code)) return fail("Use 3 or more letters or numbers for the access code, no spaces.");
      const fm = b.fund && ["item", "pct"].includes(b.fund.mode) ? b.fund.mode : null;
      let fv = null, fg = null;
      if (fm) {
        fv = Number(b.fund.value); fg = intIn(b.fund.goal, 0, 100000000, 0) || null;
        if (fm === "item" && !(fv >= 1 && fv <= 100000)) return fail("Set how much from each item goes to the group, like $5.");
        if (fm === "pct" && !(fv > 0 && fv <= 100)) return fail("Set a percent between 1% and 100%.");
        fv = fm === "item" ? Math.round(fv) : Math.round(fv * 100) / 100;
      }
      let an = null, ae = null, ar = null, at = cur ? cur.aff_token : null;
      if (b.aff && Number(b.aff.rate) > 0) {
        an = str(b.aff.name, 80); ae = str(b.aff.email, 254).toLowerCase(); ar = Math.round(Number(b.aff.rate) * 100) / 100;
        if (!an) return fail("Enter the affiliate’s name.");
        if (!emailOk(ae)) return fail("Enter the affiliate’s email, so they can follow their sales.");
        if (!(ar > 0 && ar <= 50)) return fail("Set the affiliate’s share between 1% and 50%.");
        if (!at) at = b64url(crypto.getRandomValues(new Uint8Array(18)));
      }
      const row = [slug, name, str(b.message, 600), JSON.stringify(products), closes, code || null, b.active === false ? 0 : 1, fm, fv, fg, an, ae, ar, at, now()];
      try {
        if (cur) await env.DB.prepare("UPDATE team_stores SET slug = ?, name = ?, message = ?, products = ?, closes_at = ?, code = ?, active = ?, fund_mode = ?, fund_value = ?, fund_goal = ?, aff_name = ?, aff_email = ?, aff_rate = ?, aff_token = ?, updated_at = ? WHERE id = ?").bind(...row, cur.id).run();
        else await env.DB.prepare("INSERT INTO team_stores (slug, name, message, products, closes_at, code, active, fund_mode, fund_value, fund_goal, aff_name, aff_email, aff_rate, aff_token, updated_at, id, shop_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(...row, crypto.randomUUID(), shop.id, now()).run();
        if (ae && (!cur || cur.aff_email !== ae || !cur.aff_rate)) later(sendMail(env, { to: ae, replyTo: shop.contact_email || u.email, fromName: shopSender(shop), subject: `You’re an affiliate for ${name}`,
          text: `Hi ${an.split(" ")[0]},

${shop.name} set you up as the affiliate for the ${name} store. You earn ${ar}% of its product sales.

Share the store: ${`https://${MAIN_HOST}/s/${shop.slug}/${slug}`}

See your sales and earnings any time on your private page:
https://${MAIN_HOST}/a/${at}

${shop.name}` }));
      } catch (e) { if (/UNIQUE/.test(e.message)) return fail("You already have a team store with that link. Pick another link name."); throw e; }
      const t = await env.DB.prepare("SELECT * FROM team_stores WHERE shop_id = ? AND slug = ?").bind(shop.id, slug).first();
      return json({ team: teamView(t) });
    }
    if ((m2 = path.match(/^\/api\/teams\/([a-f0-9-]{36})\/(summary|orders\.csv)$/)) && method === "GET") {
      if (!pro) return needPro("Team stores");
      const t = await env.DB.prepare("SELECT * FROM team_stores WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!t) return fail("Team store not found.", 404);
      const { results } = await env.DB.prepare("SELECT o.number, o.created_at, o.payment, o.status, o.total_cents, c.name, c.email, i.product_name, i.color, i.sizes, i.qty FROM orders o JOIN customers c ON c.id = o.customer_id JOIN order_items i ON i.order_id = o.id WHERE o.team_store_id = ? AND o.status != 'canceled' ORDER BY o.number").bind(t.id).all();
      if (m2[2] === "orders.csv") {
        const cell = (v) => { let x = v == null ? "" : String(v); if (/^[=+\-@\t\r]/.test(x)) x = "'" + x; return /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
        const rows = [["Order", "Date", "Customer", "Email", "Product", "Color", "Sizes", "Pieces", "Order total", "Payment"]].concat(results.map((r) => [r.number, new Date(r.created_at).toISOString().slice(0, 10), r.name, r.email, r.product_name, r.color, Object.entries(JSON.parse(r.sizes)).map(([k, n]) => `${k} x${n}`).join(" "), r.qty, (r.total_cents / 100).toFixed(2), r.payment]));
        return new Response("\ufeff" + rows.map((r) => r.map(cell).join(",")).join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${t.slug}-orders.csv"`, "cache-control": "no-store" } });
      }
      const groups = new Map(), orders = new Map();
      for (const r of results) {
        const k = r.product_name + "\u0000" + r.color, g = groups.get(k) || { product: r.product_name, color: r.color, sizes: {}, total: 0 };
        for (const [sz, n] of Object.entries(JSON.parse(r.sizes))) { g.sizes[sz] = (g.sizes[sz] || 0) + n; g.total += n; }
        groups.set(k, g);
        if (!orders.has(r.number)) orders.set(r.number, { number: r.number, name: r.name, total_cents: r.total_cents, payment: r.payment, status: r.status });
      }
      return json({ team: teamView(t, { raised: await teamRaised(env, t), earned: await teamEarned(env, t) }), items: [...groups.values()], orders: [...orders.values()] });
    }

    // quotes
    if (path === "/api/quotes" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM quotes WHERE shop_id = ? ORDER BY updated_at DESC LIMIT 300").bind(shop.id).all();
      return json({ pro: growth, quotes: results.map((q) => quoteView(q)) });
    }
    if ((m2 = path.match(/^\/api\/quotes\/([a-f0-9-]{36})$/)) && method === "GET") {
      const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!q) return fail("Quote not found.", 404);
      const ord = q.order_id ? await env.DB.prepare("SELECT number FROM orders WHERE id = ?").bind(q.order_id).first() : null;
      return json({ pro: growth, quote: { ...quoteView(q, true), link: `${new URL(req.url).origin}/q/${q.token}`, order_number: ord ? ord.number : null } });
    }
    if (path === "/api/quotes" && method === "POST" || (m2 = path.match(/^\/api\/quotes\/([a-f0-9-]{36})(\/send)?$/)) && (method === "PUT" || method === "DELETE" || method === "POST" && m2[2])) {
      if (!growth) return needGrowth("Online quotes");
      const cur = m2 ? await env.DB.prepare("SELECT * FROM quotes WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first() : null;
      if (m2 && !cur) return fail("Quote not found.", 404);
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM quotes WHERE id = ?").bind(cur.id).run(); return json({ ok: true }); }
      if (cur && ["approved", "declined"].includes(cur.status)) return fail("This quote is closed. Make a new one instead.");
      const t = now();
      if (m2 && m2[2]) { // send
        const items = JSON.parse(cur.items || "[]");
        if (!items.length) return fail("Add at least one line before sending.");
        const exp = cur.expires_at && cur.expires_at > t ? cur.expires_at : t + 30 * D;
        await env.DB.prepare("UPDATE quotes SET status = 'sent', sent_at = ?, expires_at = ?, updated_at = ? WHERE id = ?").bind(t, exp, t, cur.id).run();
        const link = `${new URL(req.url).origin}/q/${cur.token}`, tot = quoteTotals(cur);
        later(sendMail(env, { to: cur.email, replyTo: shop.contact_email || u.email, fromName: shopSender(shop), subject: `Your quote #Q${cur.number} from ${shop.name}: ${usd(tot.total)}`,
          text: `Hi ${cur.name.split(" ")[0]},\n\n${shop.name} sent you a quote for ${usd(tot.total)}.${cur.note ? "\n\n" + cur.note : ""}\n\nSee the details, then approve it${env.STRIPE_SECRET_KEY && shop.payments_on && shop.stripe_account ? " and pay" : ""} or ask for changes:\n${link}\n\nThis quote is good until ${new Date(exp).toDateString()}.\n\n${shop.name}` }));
        return json({ ok: true, link });
      }
      const b = (await readJson(req)) || {};
      const name = str(b.name, 80), email = str(b.email, 254).toLowerCase();
      if (!name) return fail("Enter the customer’s name.");
      if (!emailOk(email)) return fail("Enter the customer’s email.");
      const ci = cleanQuoteItems(b.items || []);
      if (ci.error && !(b.draft && (!b.items || !b.items.length))) return fail(ci.error);
      const rate = Number(b.tax_rate) || 0; if (!(rate >= 0 && rate <= 20)) return fail("Set a tax rate between 0% and 20%.");
      const row = [name, email, str(b.phone, 40), str(b.request, 2000), JSON.stringify(ci.items || []), intIn(b.discount_cents, 0, 100000000, 0), intIn(b.shipping_cents, 0, 10000000, 0), Math.round(rate * 1000) / 1000,
        str(b.note, 1000), Number(b.expires_at) > t ? Number(b.expires_at) : null, Number(b.needed_by) > 0 ? Number(b.needed_by) : null, t];
      if (cur) {
        await env.DB.prepare("UPDATE quotes SET name = ?, email = ?, phone = ?, request = ?, items = ?, discount_cents = ?, shipping_cents = ?, tax_rate = ?, note = ?, expires_at = ?, needed_by = ?, updated_at = ?, status = CASE WHEN status = 'requested' THEN 'draft' ELSE status END WHERE id = ?").bind(...row, cur.id).run();
        return json({ id: cur.id });
      }
      const id = crypto.randomUUID(), token = b64url(crypto.getRandomValues(new Uint8Array(18)));
      for (let i = 0; i < 3; i++) {
        const last = await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM quotes WHERE shop_id = ?").bind(shop.id).first();
        try {
          await env.DB.prepare("INSERT INTO quotes (name, email, phone, request, items, discount_cents, shipping_cents, tax_rate, note, expires_at, needed_by, updated_at, id, shop_id, number, token, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)").bind(...row, id, shop.id, last.n + 1, token, t).run();
          return json({ id });
        } catch (e) { if (i === 2) throw e; }
      }
    }

    // production calendar
    const ymd = (x) => { if (typeof x !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return null; const d = new Date(x + "T00:00:00Z"); return !isNaN(d) && d.toISOString().slice(0, 10) === x ? x : null; };
    if (path === "/api/calendar" && method === "GET") {
      if (!growth) return needGrowth("Production calendar");
      const sp = new URL(req.url).searchParams, from = ymd(sp.get("from")), to = ymd(sp.get("to"));
      if (!from || !to || to < from) return fail("Pick a date range.");
      const cols = "o.id, o.number, o.status, o.payment, o.print_date, o.due_date, c.name AS customer, (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) AS pieces, (SELECT name FROM team_stores WHERE id = o.team_store_id) AS team";
      const [a1, a2] = await env.DB.batch([
        env.DB.prepare(`SELECT ${cols} FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? AND o.print_date >= ? AND o.print_date <= ? AND o.status != 'canceled' ORDER BY o.print_date, o.number`).bind(shop.id, from, to),
        env.DB.prepare(`SELECT ${cols} FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? AND o.print_date IS NULL AND o.status NOT IN ('shipped', 'canceled') ORDER BY COALESCE(o.due_date, '9999'), o.number LIMIT 200`).bind(shop.id)
      ]);
      return json({ capacity: shop.day_capacity || 0, scheduled: a1.results, unscheduled: a2.results });
    }
    if ((m2 = path.match(/^\/api\/calendar\/order\/([a-f0-9-]{36})$/)) && method === "PUT") {
      if (!growth) return needGrowth("Production calendar");
      const b = (await readJson(req)) || {}, o = await env.DB.prepare("SELECT print_date, due_date FROM orders WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      const pd = "print_date" in b ? (b.print_date === null || b.print_date === "" ? null : ymd(b.print_date)) : o.print_date, dd = "due_date" in b ? (b.due_date === null || b.due_date === "" ? null : ymd(b.due_date)) : o.due_date;
      if ("print_date" in b && b.print_date && !pd || "due_date" in b && b.due_date && !dd) return fail("That date doesn’t look right.");
      await env.DB.prepare("UPDATE orders SET print_date = ?, due_date = ?, updated_at = ? WHERE id = ?").bind(pd, dd, now(), m2[1]).run();
      return json({ print_date: pd, due_date: dd });
    }
    if (path === "/api/calendar/settings" && method === "PUT") {
      if (!growth) return needGrowth("Production calendar");
      if (!owner) return ownerOnly();
      const b = (await readJson(req)) || {}, cap = intIn(b.capacity, 0, 100000, 0);
      await env.DB.prepare("UPDATE shops SET day_capacity = ?, updated_at = ? WHERE id = ?").bind(cap || null, now(), shop.id).run();
      return json({ capacity: cap });
    }

    // automations (Pro)
    if (path === "/api/automations" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM automations WHERE shop_id = ? ORDER BY created_at").bind(shop.id).all();
      return json({ pro, automations: results.map((a) => ({ id: a.id, name: a.name, trigger: a.trigger, actions: JSON.parse(a.actions), active: !!a.active, runs: a.runs })) });
    }
    if (path === "/api/automations" && method === "POST" || (m2 = path.match(/^\/api\/automations\/([a-f0-9-]{36})$/)) && (method === "PUT" || method === "DELETE")) {
      if (!pro) return needPro("Automations");
      if (!owner) return ownerOnly();
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM automations WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).run(); return json({ ok: true }); }
      const c = cleanAutomation((await readJson(req)) || {}, new Set((await members()).map((x) => x.id)));
      if (c.error) return fail(c.error);
      const t = now();
      if (m2) {
        const r = await env.DB.prepare("UPDATE automations SET name = ?, trigger = ?, actions = ?, active = ?, updated_at = ? WHERE id = ? AND shop_id = ?").bind(c.data.name, c.data.trigger, JSON.stringify(c.data.actions), c.data.active, t, m2[1], shop.id).run();
        if (!r.meta.changes) return fail("Automation not found.", 404);
        return json({ id: m2[1] });
      }
      const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM automations WHERE shop_id = ?").bind(shop.id).first();
      if (n.n >= 50) return fail("You have 50 automations, the most a shop can have.");
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO automations (id, shop_id, name, trigger, actions, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(id, shop.id, c.data.name, c.data.trigger, JSON.stringify(c.data.actions), c.data.active, t, t).run();
      return json({ id });
    }

    // batch production (Pro)
    if (path === "/api/batches" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM batches WHERE shop_id = ? ORDER BY done, created_at DESC LIMIT 200").bind(shop.id).all();
      return json({ pro, batches: results.map((b) => ({ id: b.id, name: b.name, orders: JSON.parse(b.orders).length, done: !!b.done, created_at: b.created_at })) });
    }
    if (path === "/api/batches" && method === "POST") {
      if (!pro) return needPro("Batches");
      const b = (await readJson(req)) || {}, name = str(b.name, 80) || `Batch ${new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
      const ids = [...new Set((Array.isArray(b.orders) ? b.orders : []).filter((x) => typeof x === "string"))].slice(0, 200);
      if (ids.length < 1) return fail("Pick at least one order for the batch.");
      const own = (await env.DB.prepare(`SELECT id FROM orders WHERE shop_id = ? AND status != 'canceled' AND id IN (${ids.map(() => "?").join(",")})`).bind(shop.id, ...ids).all()).results.map((r) => r.id);
      if (own.length !== ids.length) return fail("Some of those orders aren’t available.");
      const id = crypto.randomUUID(), t = now();
      await env.DB.prepare("INSERT INTO batches (id, shop_id, name, orders, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").bind(id, shop.id, name, JSON.stringify(own), t, t).run();
      return json({ id });
    }
    if ((m2 = path.match(/^\/api\/batches\/([a-f0-9-]{36})(\/status)?$/))) {
      if (!pro) return needPro("Batches");
      const bt = await env.DB.prepare("SELECT * FROM batches WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!bt) return fail("Batch not found.", 404);
      const ids = JSON.parse(bt.orders);
      if (method === "DELETE" && !m2[2]) { await env.DB.prepare("DELETE FROM batches WHERE id = ?").bind(bt.id).run(); return json({ ok: true }); }
      if (method === "PUT" && !m2[2]) { const b = (await readJson(req)) || {}; await env.DB.prepare("UPDATE batches SET name = ?, done = ?, updated_at = ? WHERE id = ?").bind(str(b.name, 80) || bt.name, b.done ? 1 : 0, now(), bt.id).run(); return json({ ok: true }); }
      if (method === "POST" && m2[2]) {
        const b = (await readJson(req)) || {};
        if (!["approved", "printing", "shipped"].includes(b.status)) return fail("Pick a status.");
        let changed = 0;
        for (const oid of ids) {
          const sub = new Request(new URL("/api/orders/" + oid, req.url), { method: "PATCH", headers: req.headers, body: JSON.stringify({ status: b.status }) });
          const r = await route(sub, env, ctx, new URL(sub.url)); if (r.ok) changed++;
        }
        if (b.status === "shipped") await env.DB.prepare("UPDATE batches SET done = 1, updated_at = ? WHERE id = ?").bind(now(), bt.id).run();
        return json({ changed });
      }
      if (method === "GET" && !m2[2]) {
        if (!ids.length) return json({ batch: { id: bt.id, name: bt.name, done: !!bt.done }, items: [], orders: [] });
        const ph = ids.map(() => "?").join(",");
        const [os, its] = await env.DB.batch([
          env.DB.prepare(`SELECT o.id, o.number, o.status, o.payment, o.total_cents, o.print_date, o.due_date, c.name AS customer FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? AND o.id IN (${ph}) ORDER BY o.number`).bind(shop.id, ...ids),
          env.DB.prepare(`SELECT i.product_name, i.color, i.sizes, i.inks FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.shop_id = ? AND o.status != 'canceled' AND o.id IN (${ph})`).bind(shop.id, ...ids)
        ]);
        const groups = new Map();
        for (const r of its.results) {
          const k = [r.product_name, r.color, r.inks || 0].join("\u0000"), g = groups.get(k) || { product: r.product_name, color: r.color, inks: r.inks, sizes: {}, total: 0 };
          for (const [sz, n] of Object.entries(JSON.parse(r.sizes))) { g.sizes[sz] = (g.sizes[sz] || 0) + n; g.total += n; }
          groups.set(k, g);
        }
        return json({ batch: { id: bt.id, name: bt.name, done: !!bt.done, created_at: bt.created_at }, items: [...groups.values()], orders: os.results });
      }
    }

    // order expenses, for profit (Growth)
    if ((m2 = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/expenses(\/([a-f0-9-]{36}))?$/))) {
      if (!growth) return needGrowth("Profit tracking");
      const o = await env.DB.prepare("SELECT id FROM orders WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (method === "DELETE" && m2[3]) { await env.DB.prepare("DELETE FROM order_expenses WHERE id = ? AND order_id = ?").bind(m2[3], o.id).run(); return json({ ok: true }); }
      if (method === "POST" && !m2[3]) {
        const b = (await readJson(req)) || {}, label = str(b.label, 80), cents = intIn(b.cents, 1, 100000000, 0);
        if (!label) return fail("Say what the cost was for, like Ink or Shipping label.");
        if (!cents) return fail("Enter the amount.");
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM order_expenses WHERE order_id = ?").bind(o.id).first();
        if (n.n >= 50) return fail("An order can have up to 50 costs.");
        await env.DB.prepare("INSERT INTO order_expenses (id, shop_id, order_id, label, cents, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(crypto.randomUUID(), shop.id, o.id, label, cents, now()).run();
        return json({ ok: true });
      }
    }

    // tasks
    if (path === "/api/tasks" && method === "GET") {
      const sp = new URL(req.url).searchParams, oid = sp.get("order");
      const q = "SELECT t.*, o.number AS order_number FROM tasks t LEFT JOIN orders o ON o.id = t.order_id WHERE t.shop_id = ?" + (oid ? " AND t.order_id = ?" : "") + " ORDER BY t.done_at IS NOT NULL, COALESCE(t.due_at, 9e15), t.created_at LIMIT 300";
      const { results } = await (oid ? env.DB.prepare(q).bind(shop.id, oid) : env.DB.prepare(q).bind(shop.id)).all();
      return json({ pro: growth, tasks: results.map((t) => ({ id: t.id, title: t.title, notes: t.notes, due_at: t.due_at, assignee: t.assignee, order_id: t.order_id, order_number: t.order_number, done: !!t.done_at, done_at: t.done_at, created_at: t.created_at })) });
    }
    if (path === "/api/tasks" && method === "POST" || (m2 = path.match(/^\/api\/tasks\/([a-f0-9-]{36})$/)) && (method === "PATCH" || method === "DELETE")) {
      if (!growth) return needGrowth("Tasks");
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM tasks WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).run(); return json({ ok: true }); }
      const b = (await readJson(req)) || {};
      if (method === "POST") {
        const title = str(b.title, 140); if (!title) return fail("Write what needs doing.");
        if (b.assignee && !(await isMember(b.assignee))) return fail("Pick someone on your team.");
        let oid = null;
        if (b.order_id) { const o = await env.DB.prepare("SELECT id FROM orders WHERE id = ? AND shop_id = ?").bind(b.order_id, shop.id).first(); if (!o) return fail("Order not found.", 404); oid = o.id; }
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tasks WHERE shop_id = ? AND done_at IS NULL").bind(shop.id).first();
        if (n.n >= 2000) return fail("You have 2,000 open tasks. Finish or delete some first.");
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO tasks (id, shop_id, title, notes, due_at, assignee, order_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, shop.id, title, str(b.notes, 1000), Number(b.due_at) > 0 ? Number(b.due_at) : null, b.assignee || null, oid, u.id, now()).run();
        if (b.assignee && b.assignee !== u.id) { const who = (await members()).find((x) => x.id === b.assignee); later(sendMail(env, { to: who.email, subject: `New task: ${title}`, text: `${u.email} gave you a task in ${shop.name}:\n\n${title}${b.notes ? "\n\n" + str(b.notes, 1000) : ""}${Number(b.due_at) > 0 ? "\n\nDue " + new Date(Number(b.due_at)).toDateString() : ""}\n\nSee your tasks: https://${MAIN_HOST}/dashboard?v=tasks` })); }
        return json({ id });
      }
      const t = await env.DB.prepare("SELECT * FROM tasks WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!t) return fail("Task not found.", 404);
      if ("assignee" in b && b.assignee && !(await isMember(b.assignee))) return fail("Pick someone on your team.");
      await env.DB.prepare("UPDATE tasks SET title = ?, notes = ?, due_at = ?, assignee = ?, done_at = ? WHERE id = ?").bind(
        "title" in b ? (str(b.title, 140) || t.title) : t.title, "notes" in b ? str(b.notes, 1000) : t.notes, "due_at" in b ? (Number(b.due_at) > 0 ? Number(b.due_at) : null) : t.due_at,
        "assignee" in b ? (b.assignee || null) : t.assignee, "done" in b ? (b.done ? (t.done_at || now()) : null) : t.done_at, t.id).run();
      return json({ ok: true });
    }

    // commissions
    if (path === "/api/commissions" && method === "GET") {
      if (!pro) return needPro("Commissions");
      const sp = new URL(req.url).searchParams; const to = Number(sp.get("to")) || now(), from = Number(sp.get("from")) || to - 30 * D;
      const { results: rates } = await env.DB.prepare("SELECT user_id, rate FROM commission_rates WHERE shop_id = ?").bind(shop.id).all();
      const { results: sums } = await env.DB.prepare("SELECT sales_rep, COUNT(*) AS orders, COALESCE(SUM(COALESCE(subtotal_cents, total_cents) - discount_cents),0) AS sales FROM orders WHERE shop_id = ? AND sales_rep IS NOT NULL AND created_at >= ? AND created_at < ? AND status != 'canceled' AND (payment = 'paid' OR status IN ('paid', 'printing', 'shipped')) GROUP BY sales_rep").bind(shop.id, from, to).all();
      const rate = new Map(rates.map((r) => [r.user_id, r.rate])), sum = new Map(sums.map((r) => [r.sales_rep, r]));
      const people = (await members()).filter((x) => owner || x.id === u.id).map((x) => {
        const r = rate.get(x.id) || 0, s2 = sum.get(x.id) || { orders: 0, sales: 0 };
        return { ...x, rate: r, orders: s2.orders, sales: s2.sales, commission: Math.round(s2.sales * r / 100) };
      });
      return json({ from, to, owner, people });
    }
    if (path === "/api/commissions" && method === "PUT") {
      if (!pro) return needPro("Commissions");
      if (!owner) return ownerOnly();
      const b = (await readJson(req)) || {}, rate = Number(b.rate);
      if (!(await isMember(b.user_id))) return fail("Pick someone on your team.");
      if (!(rate >= 0 && rate <= 50)) return fail("Set a commission between 0% and 50%.");
      await env.DB.prepare("INSERT INTO commission_rates (shop_id, user_id, rate) VALUES (?, ?, ?) ON CONFLICT (shop_id, user_id) DO UPDATE SET rate = excluded.rate").bind(shop.id, b.user_id, Math.round(rate * 100) / 100).run();
      return json({ ok: true });
    }
    if ((m2 = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/rep$/)) && method === "PUT") {
      if (!pro) return needPro("Commissions");
      const b = (await readJson(req)) || {};
      if (b.user_id && !(await isMember(b.user_id))) return fail("Pick someone on your team.");
      const r = await env.DB.prepare("UPDATE orders SET sales_rep = ?, updated_at = ? WHERE id = ? AND shop_id = ?").bind(b.user_id || null, now(), m2[1], shop.id).run();
      if (!r.meta.changes) return fail("Order not found.", 404);
      return json({ ok: true });
    }

    // texting
    if (path === "/api/texting" && method === "GET") {
      const row = await env.DB.prepare("SELECT texting, sms_month, sms_count FROM shops WHERE id = ?").bind(shop.id).first();
      return json({ pro, available: smsReady(env), on: !!row.texting, used: row.sms_month === new Date().toISOString().slice(0, 7) ? row.sms_count : 0, limit: SMS_LIMIT, owner });
    }
    if (path === "/api/texting" && method === "PUT") {
      if (!owner) return ownerOnly();
      if (!pro) return needPro("Customer texting");
      const b = (await readJson(req)) || {};
      if (b.on && !smsReady(env)) return fail("Texting isn’t switched on for Inkasaurus yet. It will be available soon.");
      await env.DB.prepare("UPDATE shops SET texting = ?, updated_at = ? WHERE id = ?").bind(b.on ? 1 : 0, now(), shop.id).run();
      return json({ on: !!b.on });
    }
    if ((m2 = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/text$/)) && method === "POST") {
      if (!pro) return needPro("Customer texting");
      if (!shop.texting) return fail("Turn on customer texting in Settings first.");
      if (await limited(env, "text:" + shop.id, 60, 60)) return fail("Too many texts at once. Wait a few minutes.", 429);
      const o = await env.DB.prepare("SELECT id, sms_to FROM orders WHERE id = ? AND shop_id = ?").bind(m2[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (!o.sms_to) return fail("This customer didn’t agree to texts, so you can only email them.");
      const b = (await readJson(req)) || {}, body = str(b.body, 300);
      if (!body) return fail("Write a message.");
      const r = await sendText(env, shop, o.id, o.sms_to, `${shop.name}: ${body}`);
      return r.error ? fail(r.error, 502) : json({ ok: true });
    }
    return fail("Not found.", 404);
  }

  if (path.startsWith("/api/products") || path.startsWith("/api/orders") || path === "/api/customers" || path === "/api/subscribers" || path === "/api/checkout" || path.startsWith("/api/coupons")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const shop = (await shopForUser(env, u)).shop;
    if (!shop) return fail("Set up your store first.", 404);

    if (path === "/api/products" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT * FROM products WHERE shop_id = ? ORDER BY created_at DESC").bind(shop.id).all();
      return json({ products: results.map(publicProduct) });
    }
    if (path === "/api/products" && method === "POST") {
      const b = await readJson(req); if (!b) return fail("Bad request.");
      const c = cleanProduct(b, true); if (c.error) return fail(c.error);
      const t = now(), id = crypto.randomUUID();
      let art = null;
      if (b.art) { const f = await saveArt(env, shop.id, b.art); if (f.error) return fail(f.error); art = f.id; }
      await env.DB.prepare("INSERT INTO products (id, shop_id, name, description, blank, colors, price_cents, art_file_id, active, created_at, updated_at, supplier, designer, ink, cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)")
        .bind(id, shop.id, c.data.name, c.data.description, c.data.blank, c.data.colors, c.data.price_cents, art, t, t, c.data.supplier, c.data.designer, c.data.ink, c.data.cost_cents).run();
      return json({ product: publicProduct(await env.DB.prepare("SELECT * FROM products WHERE id = ?").bind(id).first()) });
    }
    if ((m = path.match(/^\/api\/products\/([a-f0-9-]{36})$/))) {
      const prod = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND shop_id = ?").bind(m[1], shop.id).first();
      if (!prod) return fail("Product not found.", 404);
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM products WHERE id = ?").bind(prod.id).run(); return json({ ok: true }); }
      if (method === "PATCH") {
        const b = await readJson(req); if (!b) return fail("Bad request.");
        const c = cleanProduct({ ...publicProduct(prod), ...b }, false); if (c.error) return fail(c.error);
        let art = prod.art_file_id;
        if (b.art) { const f = await saveArt(env, shop.id, b.art); if (f.error) return fail(f.error); art = f.id; }
        const active = "active" in b ? (b.active ? 1 : 0) : prod.active;
        await env.DB.prepare("UPDATE products SET name = ?, description = ?, blank = ?, colors = ?, price_cents = ?, art_file_id = ?, active = ?, updated_at = ?, supplier = ?, designer = ?, ink = ?, cost_cents = ? WHERE id = ?")
          .bind(c.data.name, c.data.description, c.data.blank, c.data.colors, c.data.price_cents, art, active, now(), c.data.supplier, c.data.designer, c.data.ink, c.data.cost_cents, prod.id).run();
        return json({ product: publicProduct(await env.DB.prepare("SELECT * FROM products WHERE id = ?").bind(prod.id).first()) });
      }
    }
    if (path === "/api/orders" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT o.id, o.number, o.status, o.payment, o.total_cents, o.created_at, o.source, o.source_ref, c.name AS customer, c.email, (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) AS qty, (SELECT name FROM team_stores WHERE id = o.team_store_id) AS team FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? ORDER BY o.created_at DESC LIMIT 500"
      ).bind(shop.id).all();
      return json({ orders: results });
    }
    if ((m = path.match(/^\/api\/orders\/([a-f0-9-]{36})\/proofs$/)) && method === "POST") {
      const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(m[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (await limited(env, "proofsend:" + shop.id, 60, 60)) return fail("Too many proofs sent. Try again in an hour.", 429);
      const b = await readJson(req); if (!b) return fail("Bad request.");
      let fileId = null;
      if (b.data) { const f = await saveArt(env, shop.id, b.data); if (f.error) return fail(f.error); fileId = f.id; }
      else if (b.file && /^[a-f0-9-]{36}$/.test(b.file) && (await env.DB.prepare("SELECT 1 FROM files WHERE id = ? AND shop_id = ?").bind(b.file, shop.id).first())) fileId = b.file;
      if (!fileId) return fail("Add a proof image first.");
      await env.DB.prepare("UPDATE proofs SET status = 'changes', reply = CASE WHEN reply = '' THEN '(replaced by a newer proof)' ELSE reply END WHERE order_id = ? AND status = 'pending'").bind(o.id).run();
      await env.DB.batch([
        env.DB.prepare("INSERT INTO proofs (id, order_id, shop_id, file_id, note, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)").bind(crypto.randomUUID(), o.id, shop.id, fileId, str(b.note, 1000), now()),
        env.DB.prepare("UPDATE orders SET status = 'proof_sent', updated_at = ? WHERE id = ? AND status IN ('new', 'proof_sent', 'approved')").bind(now(), o.id)
      ]);
      const trackUrl = o.track_token ? `${new URL(req.url).origin}/track/${o.track_token}` : "";
      later(textOrder(env, shop.id, o.id, `Your proof for order #${o.number} is ready. Approve it or ask for changes: ${trackUrl}`));
      later(sendMail(env, { to: o.email, replyTo: u.email, fromName: shopSender(shop), subject: `Your proof for order #${o.number} from ${shop.name} is ready`,
        text: `Hi ${o.customer},\n\n${shop.name} sent a proof for order #${o.number}. Take a look and approve it, or ask for changes:\n${trackUrl}${b.note ? "\n\nNote from the shop:\n" + str(b.note, 1000) : ""}\n\nNothing prints until you approve.` }));
      return json({ ok: true });
    }
    if ((m = path.match(/^\/api\/orders\/([a-f0-9-]{36})$/))) {
      const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(m[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (method === "PATCH") {
        const b = await readJson(req); if (!b) return fail("Bad request.");
        if (b.tracking !== undefined) {
          const tn = str(b.tracking, 60).replace(/\s+/g, ""), carrier = ["usps", "ups", "fedex", "dhl", "other"].includes(b.carrier) ? b.carrier : "other";
          if (tn && !/^[A-Za-z0-9-]{4,60}$/.test(tn)) return fail("That tracking number doesn’t look right.");
          await env.DB.prepare("UPDATE orders SET tracking_number = ?, carrier = ?, updated_at = ? WHERE id = ?").bind(tn || null, tn ? carrier : null, now(), o.id).run();
          o.tracking_number = tn || null; o.carrier = tn ? carrier : null;
          if (o.source && o.status === "shipped" && b.status === undefined) later(fulfillOutside(env, shop.id, o.id));
        }
        if (b.status !== undefined) {
          if (!ORDER_STATUSES.includes(b.status)) return fail("Unknown status.");
          const was = o.status;
          await env.DB.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").bind(b.status, now(), o.id).run();
          o.status = b.status;
          if (was !== b.status) later(runAutomations(env, shop.id, o.id, "status:" + b.status));
          const trackUrl = o.track_token ? `${new URL(req.url).origin}/track/${o.track_token}` : "";
          if (b.status === "shipped" && o.source) later(fulfillOutside(env, shop.id, o.id));
          if (b.status === "shipped" && was !== "shipped" && !o.source) later(textOrder(env, shop.id, o.id, `Your order #${o.number} has shipped!${o.tracking_number ? ` Tracking: ${o.tracking_number}.` : ""} ${trackUrl}`));
          if (b.status === "shipped" && was !== "shipped" && !o.source) later(sendMail(env, { to: o.email, replyTo: u.email, fromName: shopSender(shop), subject: `Your order #${o.number} from ${shop.name} has shipped`, text: `Hi ${o.customer},\n\nGood news: your order #${o.number} from ${shop.name} is on its way.${o.tracking_number ? `\n\nTracking number (${(o.carrier || "").toUpperCase()}): ${o.tracking_number}` : ""}${trackUrl ? `\n\nFollow your order here:\n${trackUrl}` : ""}\n\nQuestions? Just reply to this email.` }));
        }
      }
      const { results } = await env.DB.prepare("SELECT product_name, blank, color, sizes, qty, unit_cents, art_file_id, image, design, mockup_file_id, inks, cost_cents FROM order_items WHERE order_id = ?").bind(o.id).all();
      const cfgO = checkoutCfg(shop);
      const exps = growthOn(shop) ? (await env.DB.prepare("SELECT id, label, cents FROM order_expenses WHERE order_id = ? ORDER BY created_at").bind(o.id).all()).results : [];
      const costItems = results.reduce((n, r) => n + r.qty * (r.cost_cents || 0), 0), costOther = exps.reduce((n, e) => n + e.cents, 0);
      const netSales = (o.subtotal_cents ?? o.total_cents) - (o.discount_cents || 0);
      const profit = growthOn(shop) ? { sales: netSales, product_costs: costItems, expenses: exps, other_costs: costOther, profit: netSales - costItems - costOther } : null;
      return json({ order: { id: o.id, number: o.number, status: o.status, payment: o.payment, paid_at: o.paid_at, total_cents: o.total_cents, notes: o.notes, created_at: o.created_at, customer: o.customer, email: o.email, phone: o.phone,
        subtotal_cents: o.subtotal_cents ?? o.total_cents, discount_cents: o.discount_cents || 0, shipping_cents: o.shipping_cents || 0, tax_cents: o.tax_cents || 0, tax_label: cfgO.tax_label, coupon_code: o.coupon_code,
        ship_method: o.ship_method, ship_address: o.ship_address ? JSON.parse(o.ship_address) : null, tracking_number: o.tracking_number, carrier: o.carrier,
        track_url: o.track_token ? `${new URL(req.url).origin}/track/${o.track_token}` : null, proofs: await trackProofs(env, o.id),
        team: o.team_store_id ? ((await env.DB.prepare("SELECT name FROM team_stores WHERE id = ?").bind(o.team_store_id).first()) || {}).name || null : null, sales_rep: o.sales_rep || null,
        print_date: o.print_date || null, due_date: o.due_date || null, paid_cents: o.paid_cents || 0, deposit_cents: o.deposit_cents || 0, profit, growth: growthOn(shop), pro: proOn(shop),
        source: o.source || null, source_ref: o.source_ref || null, ext_fulfilled: !!o.ext_fulfilled, ext_error: o.ext_error || null, qbo_id: o.qbo_id || null, qbo_error: o.qbo_error || null, qbo_at: o.qbo_at || null,
        qbo: !!(await env.DB.prepare("SELECT 1 FROM connections WHERE shop_id = ? AND provider = 'quickbooks'").bind(shop.id).first()),
        sms: !!o.sms_to, texts: (await env.DB.prepare("SELECT direction, body, status, created_at FROM texts WHERE order_id = ? ORDER BY created_at DESC LIMIT 50").bind(o.id).all()).results,
        job: await (async () => { const j = await env.DB.prepare("SELECT j.id, j.status, j.quote_cents, j.quote_note, j.tracking_number, j.carrier, s.name AS partner FROM jobs j JOIN shops s ON s.id = j.partner_shop_id WHERE j.order_id = ? ORDER BY j.created_at DESC LIMIT 1").bind(o.id).first(); return j || null; })(),
        items: results.map((r) => ({ ...r, sizes: JSON.parse(r.sizes), design: r.design ? JSON.parse(r.design) : null, mockup_url: r.mockup_file_id ? "/api/files/" + r.mockup_file_id : null })) } });
    }
    if (path === "/api/checkout") {
      if (method === "PUT") {
        const b = await readJson(req); if (!b) return fail("Bad request.");
        const rate = Number(b.tax_rate);
        if (b.tax_mode === "rate" && !(rate >= 0 && rate <= 20)) return fail("Set a tax rate between 0% and 20%.");
        if (b.flat && !(intIn(b.flat_cents, -1, 100000, -1) >= 0)) return fail("Set a shipping price.");
        const cfg = { ship: { pickup: !!b.pickup, pickup_note: str(b.pickup_note, 200), flat: !!b.flat, flat_cents: intIn(b.flat_cents, 0, 100000, 0), free_over_cents: intIn(b.free_over_cents, 0, 10000000, 0) },
          tax: { mode: b.tax_mode === "rate" ? "rate" : "none", rate: Math.round((rate || 0) * 1000) / 1000, label: str(b.tax_label, 40) || "Sales tax" },
          deposit: { pct: intIn(b.deposit_pct, 0, 90, 0), over_cents: intIn(b.deposit_over_cents, 0, 100000000, 0) } };
        if (cfg.deposit.pct && !growthOn(shop)) return fail("Deposits are part of the Growth plan.", 403);
        await env.DB.prepare("UPDATE shops SET checkout = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(cfg), now(), shop.id).run();
        shop.checkout = JSON.stringify(cfg);
      }
      return json({ checkout: checkoutCfg(shop) });
    }
    if (path === "/api/coupons" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT id, code, kind, value, min_cents, max_uses, uses, ends_at, active, created_at FROM coupons WHERE shop_id = ? ORDER BY created_at DESC").bind(shop.id).all();
      return json({ coupons: results });
    }
    if (path === "/api/coupons" && method === "POST") {
      const b = await readJson(req); if (!b) return fail("Bad request.");
      const code = str(b.code, 40).toUpperCase().replace(/\s+/g, "");
      if (!/^[A-Z0-9_-]{3,24}$/.test(code)) return fail("Use 3 to 24 letters or numbers for the code, like SPRING10.");
      const kind = b.kind === "amount" ? "amount" : "percent";
      const value = kind === "percent" ? intIn(b.value, 0, 100, 0) : intIn(b.value, 0, 10000000, 0);
      if (kind === "percent" && !(value >= 1 && value <= 100)) return fail("Set a percent between 1 and 100.");
      if (kind === "amount" && !(value >= 100)) return fail("Set an amount of $1 or more.");
      const max = b.max_uses === null || b.max_uses === "" || b.max_uses === undefined ? null : intIn(b.max_uses, 1, 1000000, null);
      const ends = b.ends_at ? intIn(b.ends_at, Date.now(), Date.now() + 5 * 365 * 864e5, null) : null;
      if (b.ends_at && !ends) return fail("Pick an end date in the future.");
      if ((await env.DB.prepare("SELECT COUNT(*) AS n FROM coupons WHERE shop_id = ?").bind(shop.id).first()).n >= 200) return fail("You can have up to 200 codes. Delete some old ones first.");
      try {
        await env.DB.prepare("INSERT INTO coupons (id, shop_id, code, kind, value, min_cents, max_uses, ends_at, active, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)")
          .bind(crypto.randomUUID(), shop.id, code, kind, value, intIn(b.min_cents, 0, 10000000, 0), max, ends, now()).run();
      } catch (e) { return fail("You already have a code called " + code + ".", 409); }
      return json({ ok: true });
    }
    if ((m = path.match(/^\/api\/coupons\/([a-f0-9-]{36})$/))) {
      const c = await env.DB.prepare("SELECT id FROM coupons WHERE id = ? AND shop_id = ?").bind(m[1], shop.id).first();
      if (!c) return fail("Code not found.", 404);
      if (method === "DELETE") { await env.DB.prepare("DELETE FROM coupons WHERE id = ?").bind(c.id).run(); return json({ ok: true }); }
      if (method === "PATCH") { const b = await readJson(req); await env.DB.prepare("UPDATE coupons SET active = ? WHERE id = ?").bind(b && b.active ? 1 : 0, c.id).run(); return json({ ok: true }); }
    }
    if (path === "/api/subscribers" && method === "GET") {
      const { results } = await env.DB.prepare("SELECT email, created_at FROM subscribers WHERE shop_id = ? ORDER BY created_at DESC LIMIT 5000").bind(shop.id).all();
      return json({ subscribers: results });
    }
    if (path === "/api/customers" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT c.id, c.name, c.email, c.phone, c.created_at, COUNT(o.id) AS orders, COALESCE(SUM(CASE WHEN o.status <> 'canceled' THEN o.total_cents END), 0) AS spent_cents, MAX(o.created_at) AS last_order FROM customers c LEFT JOIN orders o ON o.customer_id = c.id WHERE c.shop_id = ? GROUP BY c.id ORDER BY last_order DESC LIMIT 1000"
      ).bind(shop.id).all();
      return json({ customers: results });
    }
  }

  return fail("Not found.", 404);
}


/* ---------- pre-launch gate ----------
   While LAUNCHED is false, visitors see a "coming soon" page. Anyone who opens the private
   preview link (?preview=<key>) gets a cookie that shows the real site on that device.
   Only the SHA-256 of the key is stored here. Flip LAUNCHED to true to open the site to everyone. */
const LAUNCHED = true;
// While true, the site is open to anyone with the link but tells search engines and other
// crawlers to stay out: robots.txt blocks everything and every response says noindex.
// Set to false on launch day so people can find Inkasaurus on Google.
const HIDE_FROM_SEARCH = true;
// IndexNow lets Bing (and Yandex, Naver, Seznam, Yep) know the moment a page changes.
// The key is public by design: search engines check it against /<key>.txt on this site.
const INDEXNOW_KEY = "bbc6bc8ac96a59e20667e8c1305b2950";
// Public pages for the sitemap and IndexNow, with their source files.
const SEO_PAGES = [["/", "1.0", "index.html"], ["/compare/deconetwork", "0.7", "compare/deconetwork.html"], ["/compare/printavo", "0.7", "compare/printavo.html"], ["/signup", "0.8", "signup.html"], ["/terms", "0.3", "terms.html"], ["/privacy", "0.3", "privacy.html"]];
// AI search and assistant crawlers welcomed at launch (they follow the same rules as everyone).
const AI_BOTS = ["OAI-SearchBot", "ChatGPT-User", "GPTBot", "PerplexityBot", "Perplexity-User", "ClaudeBot", "Claude-SearchBot", "Claude-User", "Google-Extended", "Applebot-Extended", "Bingbot", "CCBot"];
const ROBOTS_DISALLOW = ["/api/", "/dashboard", "/builder", "/track/", "/q/", "/a/", "/print/", "/join", "/reset", "/login", "/onboarding"];
function robotsTxt() {
  if (HIDE_FROM_SEARCH) return "User-agent: *\nDisallow: /\n";
  const rules = ROBOTS_DISALLOW.map((d) => `Disallow: ${d}`).join("\n");
  return `User-agent: *\n${rules}\n\n${AI_BOTS.map((b) => `User-agent: ${b}`).join("\n")}\nAllow: /\n${rules}\n\nSitemap: https://${MAIN_HOST}/sitemap.xml\n`;
}
const PREVIEW_HASH = "a1fd047b0a23e0d3739d7cfc45181ca25f3ca275c8eb421141727953142a6460";
const MAIN_HOST = "inkasaurus.com";
const PREVIEW_COOKIE = "inka_preview";
function comingSoon() {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Inkasaurus, coming soon</title><meta name="robots" content="noindex"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><style>body{margin:0;min-height:100svh;display:grid;place-items:center;font:400 17px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f5f2;color:#17171b;text-align:center;padding:24px}main{max-width:440px}img{width:min(320px,80vw);height:auto}h1{font-size:30px;letter-spacing:-.03em;margin:28px 0 8px}p{color:#5e5b56;margin:0}</style></head><body><main><img src="/logo.svg" alt="Inkasaurus"><h1>Coming soon</h1><p>The all-in-one platform for print shops and apparel brands is almost ready.</p></main></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}
async function previewGate(req, url) {
  if (LAUNCHED) return null;
  if (url.pathname === "/favicon.svg" || url.pathname === "/logo.svg" || url.pathname === "/api/stripe/webhook" || url.pathname === "/api/sms/inbound" || url.pathname.startsWith("/api/unsub/")) return null;
  const key = url.searchParams.get("preview");
  if (key && (await sha256(key)) === PREVIEW_HASH) {
    url.searchParams.delete("preview");
    return new Response(null, { status: 302, headers: { location: url.pathname + url.search, "set-cookie": `${PREVIEW_COOKIE}=${key}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${90 * 86400}` } });
  }
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)inka_preview=([A-Za-z0-9_-]{10,80})/);
  if (m && (await sha256(m[1])) === PREVIEW_HASH) return null;
  if (url.pathname.startsWith("/api/")) return fail("Inkasaurus isn’t open yet.", 403);
  return comingSoon();
}

// Security headers on every response
function secure(res, url) {
  const r = new Response(res.body, res);
  const h = r.headers;
  h.set("x-content-type-options", "nosniff");
  h.set("referrer-policy", /^\/(track|q\/|a\/|join)/.test(url.pathname) ? "no-referrer" : "strict-origin-when-cross-origin");
  h.set("x-frame-options", "SAMEORIGIN");
  h.set("permissions-policy", "camera=(), microphone=(), geolocation=(), payment=(), usb=()");
  h.set("cross-origin-opener-policy", "same-origin-allow-popups");
  if (url.protocol === "https:") h.set("strict-transport-security", "max-age=31536000");
  const ct = h.get("content-type") || "";
  if (ct.includes("text/html")) {
    h.set("content-security-policy", "frame-ancestors 'self'; base-uri 'self'; object-src 'none'; form-action 'self' https://checkout.stripe.com https://connect.stripe.com");
    if (/^\/(track|q\/|a\/|join|dashboard|builder|login|reset|onboarding)/.test(url.pathname)) h.set("x-robots-tag", "noindex");
  }
  if (r.status === 200 && /^\/(fonts|vendor)\//.test(url.pathname)) h.set("cache-control", "public, max-age=31536000, immutable");
  else if (r.status === 200 && /^\/img\/.+\.(webp|png|jpg|svg)$/.test(url.pathname)) h.set("cache-control", "public, max-age=604800, stale-while-revalidate=86400");
  if (HIDE_FROM_SEARCH) h.set("x-robots-tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  return r;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/sitemap.xml" && url.hostname.endsWith(MAIN_HOST)) {
      const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${SEO_PAGES.map(([p, pr]) => `  <url><loc>https://${MAIN_HOST}${p}</loc><priority>${pr}</priority></url>`).join("\n")}\n</urlset>\n`;
      return secure(new Response(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" } }), url);
    }
    if (url.pathname === "/robots.txt") return secure(new Response(robotsTxt(), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=300" } }), url);
    if (url.pathname === `/${INDEXNOW_KEY}.txt`) return secure(new Response(INDEXNOW_KEY, { headers: { "content-type": "text/plain; charset=utf-8" } }), url);
    if (url.pathname === "/llms.txt" && HIDE_FROM_SEARCH) return secure(new Response("Not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } }), url);
    return secure(await route(req, env, ctx, url), url);
  },
  async scheduled(event, env, ctx) {
    if (event.cron === "41 14 * * *") ctx.waitUntil(runReminders(env).then((r) => console.log("reminders sent", r.sent)).catch((e) => console.error("reminders", e)));
    ctx.waitUntil(runCartEmails(env).then((r) => console.log("cart emails sent", r.sent)).catch((e) => console.error("carts", e)));
    if (event.cron === "17 * * * *") ctx.waitUntil(runConnections(env).then((r) => console.log("connections synced", r.synced)).catch((e) => console.error("connections", e)));
  }
};

async function route(req, env, ctx, url) {
  {
    // One main address: send www and the old workers.dev address to inkasaurus.com
    if (url.hostname !== MAIN_HOST && url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && (url.hostname === "www." + MAIN_HOST || url.hostname.endsWith(".workers.dev")) && (req.method === "GET" || req.method === "HEAD")) {
      return Response.redirect("https://" + MAIN_HOST + url.pathname + url.search, 301);
    }
    const gated = await previewGate(req, url);
    if (gated) return gated;
    const h = url.hostname;
    if (url.pathname === "/logo.svg" || url.pathname === "/favicon.svg") return env.ASSETS.fetch(req);
    if (h !== MAIN_HOST && h !== "www." + MAIN_HOST && h !== "localhost" && h !== "127.0.0.1" && !h.endsWith(".workers.dev")) {
      const own = await env.DB.prepare("SELECT slug FROM shops WHERE domain = ?").bind(h).first();
      if (!own) return new Response("This web address isn’t connected to a store.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
      const p = url.pathname, mine = (x) => x === own.slug;
      const sm = p.match(/^\/(?:s|api\/store)\/([a-z0-9-]{2,44})/);
      const okPath = p === "/" || p === "/favicon.svg" || p === "/logo.svg" || p === "/api/health" || /^\/(app|img|fonts|vendor)\//.test(p) || /^\/api\/(track|files|quote)\//.test(p) || /^\/(track|q)\//.test(p) || (sm && mine(sm[1]));
      if (!okPath) return Response.redirect("https://" + MAIN_HOST + p + url.search, 302);
      if (p === "/") {
        const page = await env.ASSETS.fetch(new Request(new URL("/store", url), req));
        return new HTMLRewriter().on("head", { element(el) { el.prepend(`<base href="/"><script>window.INKA_SLUG=${JSON.stringify(own.slug)}</script>`, { html: true }); } }).transform(page);
      }
    }
    if (url.pathname.startsWith("/api/") || /^\/print\/(order|batch)\/[a-f0-9-]{36}$/.test(url.pathname)) {
      try { return await api(req, env, url.pathname, ctx); }
      catch (e) { console.error(e); return fail("Something went wrong on our side. Please try again.", 500); }
    }
    if (/^\/a\/[A-Za-z0-9_-]{20,40}\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/affiliate", url), req));
      return new HTMLRewriter().on("head", { element(el) { el.prepend('<base href="/">', { html: true }); } }).transform(page);
    }
    if (/^\/q\/[A-Za-z0-9_-]{20,40}\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/quote", url), req));
      return new HTMLRewriter().on("head", { element(el) { el.prepend('<base href="/">', { html: true }); } }).transform(page);
    }
    if (/^\/track\/[A-Za-z0-9_-]{20,40}\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/track", url), req));
      return new HTMLRewriter().on("head", { element(el) { el.prepend('<base href="/">', { html: true }); } }).transform(page);
    }
    if (/^\/s\/[a-z0-9-]{2,44}(\/[a-z0-9-]{2,44})?\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/store", url), req));
      return new HTMLRewriter().on("head", { element(el) { el.prepend('<base href="/">', { html: true }); } }).transform(page);
    }
    return env.ASSETS.fetch(req);
  }
}
