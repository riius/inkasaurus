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
  "classic-tee": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white", "black", "royal"] },
  "long-sleeve": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white"] },
  "hoodie": { sizes: ["S", "M", "L", "XL", "2XL"], colors: ["white"] },
  "tote": { sizes: ["One size"], colors: ["natural"] }
};
const TIERS = [[144, 0.30], [48, 0.20], [12, 0.10], [1, 0]];
const unitPrice = (base, qty) => Math.round(base * (1 - (TIERS.find((t) => qty >= t[0]) || [1, 0])[1]));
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
    name: s.name, slug: s.slug, kind: s.kind, look: s.look, brand_color: s.brand_color,
    sections: JSON.parse(s.sections), blanks: JSON.parse(s.blanks),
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
  if ("blanks" in b) { if (!Array.isArray(b.blanks) || !b.blanks.length || b.blanks.some((x) => !BLANKS.includes(x))) return { error: "Pick at least one shirt color." }; out.blanks = JSON.stringify([...new Set(b.blanks)]); }
  return { data: out };
}


function publicProduct(p) {
  return { id: p.id, name: p.name, description: p.description, blank: p.blank, colors: JSON.parse(p.colors), price_cents: p.price_cents, art_url: p.art_file_id ? "/api/files/" + p.art_file_id : null, active: p.active === undefined ? 1 : p.active };
}
function cleanProduct(b, isNew) {
  const name = str(b.name, 80), description = str(b.description, 600);
  if (name.length < 2) return { error: "Give the product a name." };
  if (!CATALOG[b.blank]) return { error: "Pick a blank from the catalog." };
  const colors = Array.isArray(b.colors) ? [...new Set(b.colors)].filter((c) => CATALOG[b.blank].colors.includes(c)) : [];
  if (!colors.length) return { error: "Pick at least one color." };
  const price = Math.round(Number(b.price_cents));
  if (!(price >= 100 && price <= 100000)) return { error: "Set a price between $1 and $1,000." };
  return { data: { name, description, blank: b.blank, colors: JSON.stringify(colors), price_cents: price } };
}
async function saveArt(env, shopId, dataUrl) {
  const m = typeof dataUrl === "string" && dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { error: "Artwork must be a PNG, JPG or WebP image." };
  if (m[2].length > 1600000) return { error: "That image is too large. Try one under about 1 MB." };
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO files (id, shop_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, shopId, m[1], m[2], now()).run();
  return { id };
}

/* ---------- email (Resend) ---------- */
async function sendMail(env, { to, subject, text, replyTo }) {
  if (!env.RESEND_API_KEY || !to) return false;
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM || "Inkasaurus <onboarding@resend.dev>", to: [to], subject, text, ...(replyTo ? { reply_to: replyTo } : {}) })
    });
    return r.ok;
  } catch (e) { console.error("mail", e); return false; }
}
const sendResetEmail = (env, to, link) => sendMail(env, { to, subject: "Reset your Inkasaurus password", text: `Someone asked to reset the password for your Inkasaurus account.\n\nChoose a new password here (the link works for 1 hour):\n${link}\n\nIf this wasn't you, you can ignore this email.` });
const usd = (c) => "$" + (c / 100).toFixed(2);
function itemLines(items) { return items.map((x) => `- ${x.name}, ${x.color}: ${Object.entries(x.sizes).map(([k, n]) => `${k} x${n}`).join(", ")} (${x.qty} pcs, ${usd(x.unit * x.qty)})`).join("\n"); }

/* ---------- store layouts (drag-and-drop builder) ---------- */
const BLOCK_TYPES = ["announcement", "hero", "products", "featured", "imagetext", "text", "bulk", "countdown", "steps", "faq", "testimonials", "contact", "spacer"];
function cleanValue(v, depth) {
  if (typeof v === "string") return v.slice(0, 2000);
  if (typeof v === "number") return Number.isFinite(v) ? Math.max(-1e9, Math.min(1e9, v)) : 0;
  if (typeof v === "boolean") return v;
  if (Array.isArray(v) && depth < 3) return v.slice(0, 20).map((x) => cleanValue(x, depth + 1)).filter((x) => x !== null);
  if (v && typeof v === "object" && depth < 3) { const o = {}; for (const k of Object.keys(v).slice(0, 30)) if (/^[a-z_]{1,24}$/i.test(k)) o[k] = cleanValue(v[k], depth + 1); return o; }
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
    if (origin && new URL(origin).host !== new URL(req.url).host) return fail("Request blocked.", 403);
  }
  const ip = req.headers.get("cf-connecting-ip") || "local";

  if (path === "/api/health") return json({ ok: true, mode: "cloudflare", email: !!env.RESEND_API_KEY });

  if (path === "/api/me" && method === "GET") {
    const u = await currentUser(env, req);
    if (!u) return json({ user: null, shop: null });
    const s = await env.DB.prepare("SELECT * FROM shops WHERE owner_id = ?").bind(u.id).first();
    return json({ user: publicUser(u), shop: publicShop(s) });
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
    const existing = await env.DB.prepare("SELECT * FROM shops WHERE owner_id = ?").bind(u.id).first();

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
    const { results } = await env.DB.prepare("SELECT id, name, description, blank, colors, price_cents, art_file_id FROM products WHERE shop_id = ? AND active = 1 ORDER BY created_at").bind(shop.id).all();
    const p = publicShop(shop);
    return json({ shop: { name: p.name, slug: p.slug, look: p.look, brand_color: p.brand_color, sections: p.sections, kind: p.kind }, layout: parseLayout(shop.layout), products: results.map(publicProduct), tiers: TIERS });
  }
  if ((m = path.match(/^\/api\/store\/([a-z0-9-]{2,44})\/orders$/)) && method === "POST") {
    if (await limited(env, "order:" + ip, 20, 60)) return fail("Too many orders from this network. Try again in an hour.", 429);
    const shop = await env.DB.prepare("SELECT s.id, s.name, u.email AS owner_email FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.slug = ?").bind(m[1]).first();
    if (!shop) return fail("We couldn’t find that store.", 404);
    const b = await readJson(req); if (!b) return fail("Bad request.");
    const name = str(b.name, 80), email = str(b.email, 254).toLowerCase(), phone = str(b.phone, 40), notes = str(b.notes, 1000);
    if (!name) return fail("Please enter your name.");
    if (!emailOk(email)) return fail("Please enter a valid email address.");
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 20) return fail("Add at least one item to your order.");
    const items = []; let total = 0;
    for (const it of b.items) {
      const prod = await env.DB.prepare("SELECT * FROM products WHERE id = ? AND shop_id = ? AND active = 1").bind(str(it.product_id, 36), shop.id).first();
      if (!prod) return fail("One of those products is no longer available.");
      const colors = JSON.parse(prod.colors), cat = CATALOG[prod.blank];
      if (!colors.includes(it.color)) return fail("Pick a color that’s offered for " + prod.name + ".");
      const sizes = {}; let qty = 0;
      for (const sz of cat.sizes) { const n = Math.max(0, Math.min(5000, parseInt((it.sizes || {})[sz], 10) || 0)); if (n) { sizes[sz] = n; qty += n; } }
      if (!qty) return fail("Choose at least one size and quantity for " + prod.name + ".");
      const unit = unitPrice(prod.price_cents, qty);
      total += unit * qty;
      items.push({ prod, color: it.color, sizes, qty, unit });
    }
    const t = now();
    let cust = await env.DB.prepare("SELECT id FROM customers WHERE shop_id = ? AND email = ?").bind(shop.id, email).first();
    if (!cust) { cust = { id: crypto.randomUUID() }; await env.DB.prepare("INSERT INTO customers (id, shop_id, name, email, phone, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(cust.id, shop.id, name, email, phone, t).run(); }
    else await env.DB.prepare("UPDATE customers SET name = ?, phone = CASE WHEN ? = '' THEN phone ELSE ? END WHERE id = ?").bind(name, phone, phone, cust.id).run();
    const orderId = crypto.randomUUID();
    let number = 1001;
    for (let i = 0; i < 3; i++) {
      const last = await env.DB.prepare("SELECT COALESCE(MAX(number), 1000) AS n FROM orders WHERE shop_id = ?").bind(shop.id).first();
      number = last.n + 1;
      try {
        await env.DB.batch([
          env.DB.prepare("INSERT INTO orders (id, shop_id, number, customer_id, status, total_cents, notes, created_at, updated_at) VALUES (?, ?, ?, ?, 'new', ?, ?, ?, ?)").bind(orderId, shop.id, number, cust.id, total, notes, t, t),
          ...items.map((x) => env.DB.prepare("INSERT INTO order_items (id, order_id, product_id, product_name, blank, color, sizes, qty, unit_cents, art_file_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(crypto.randomUUID(), orderId, x.prod.id, x.prod.name, x.prod.blank, x.color, JSON.stringify(x.sizes), x.qty, x.unit, x.prod.art_file_id))
        ]);
        break;
      } catch (e) { if (i === 2) throw e; }
    }
    const lines = itemLines(items.map((x) => ({ name: x.prod.name, color: x.color, sizes: x.sizes, qty: x.qty, unit: x.unit })));
    const origin = new URL(req.url).origin;
    later(Promise.all([
      sendMail(env, { to: shop.owner_email, replyTo: email, subject: `New order #${number} from ${name} (${usd(total)})`,
        text: `You have a new order on ${shop.name}.\n\nOrder #${number}\nCustomer: ${name} <${email}>${phone ? "\nPhone: " + phone : ""}\n\n${lines}\n\nTotal: ${usd(total)}${notes ? "\n\nNotes from the customer:\n" + notes : ""}\n\nOpen it in your dashboard: ${origin}/dashboard\n\nReply to this email to reach the customer.` }),
      sendMail(env, { to: email, replyTo: shop.owner_email, subject: `We got your order #${number} from ${shop.name}`,
        text: `Hi ${name},\n\nThanks for your order with ${shop.name}. Here's what you sent:\n\n${lines}\n\nTotal: ${usd(total)}\n\nNo payment has been taken. ${shop.name} will contact you to confirm the details and send an invoice.\n\nQuestions? Just reply to this email.` })
    ]));
    return json({ order: { number, total_cents: total } });
  }

  /* ---------- shop owner: builder layout and uploads ---------- */
  if (path === "/api/layout" || path === "/api/layout/publish" || (path === "/api/files" && method === "POST")) {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const shop = await env.DB.prepare("SELECT id, layout, layout_draft FROM shops WHERE owner_id = ?").bind(u.id).first();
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
    const shop = await env.DB.prepare("SELECT id FROM shops WHERE owner_id = ?").bind(u.id).first();
    const q = [];
    if (shop) q.push(
      env.DB.prepare("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE shop_id = ?)").bind(shop.id),
      env.DB.prepare("DELETE FROM orders WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM customers WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM products WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM files WHERE shop_id = ?").bind(shop.id),
      env.DB.prepare("DELETE FROM shops WHERE id = ?").bind(shop.id));
    q.push(
      env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM password_resets WHERE user_id = ?").bind(u.id),
      env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id));
    await env.DB.batch(q);
    return json({ ok: true }, 200, { "set-cookie": sessionCookie("", req, 0) });
  }

  /* ---------- shop owner: products, orders, customers ---------- */
  if (path.startsWith("/api/products") || path.startsWith("/api/orders") || path === "/api/customers") {
    const u = await currentUser(env, req);
    if (!u) return fail("Please log in again.", 401);
    const shop = await env.DB.prepare("SELECT id, name FROM shops WHERE owner_id = ?").bind(u.id).first();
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
      await env.DB.prepare("INSERT INTO products (id, shop_id, name, description, blank, colors, price_cents, art_file_id, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)")
        .bind(id, shop.id, c.data.name, c.data.description, c.data.blank, c.data.colors, c.data.price_cents, art, t, t).run();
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
        await env.DB.prepare("UPDATE products SET name = ?, description = ?, blank = ?, colors = ?, price_cents = ?, art_file_id = ?, active = ?, updated_at = ? WHERE id = ?")
          .bind(c.data.name, c.data.description, c.data.blank, c.data.colors, c.data.price_cents, art, active, now(), prod.id).run();
        return json({ product: publicProduct(await env.DB.prepare("SELECT * FROM products WHERE id = ?").bind(prod.id).first()) });
      }
    }
    if (path === "/api/orders" && method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT o.id, o.number, o.status, o.total_cents, o.created_at, c.name AS customer, c.email, (SELECT COALESCE(SUM(qty),0) FROM order_items WHERE order_id = o.id) AS qty FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.shop_id = ? ORDER BY o.created_at DESC LIMIT 500"
      ).bind(shop.id).all();
      return json({ orders: results });
    }
    if ((m = path.match(/^\/api\/orders\/([a-f0-9-]{36})$/))) {
      const o = await env.DB.prepare("SELECT o.*, c.name AS customer, c.email, c.phone FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = ? AND o.shop_id = ?").bind(m[1], shop.id).first();
      if (!o) return fail("Order not found.", 404);
      if (method === "PATCH") {
        const b = await readJson(req); if (!b || !ORDER_STATUSES.includes(b.status)) return fail("Unknown status.");
        const was = o.status;
        await env.DB.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?").bind(b.status, now(), o.id).run();
        o.status = b.status;
        if (b.status === "shipped" && was !== "shipped") later(sendMail(env, { to: o.email, replyTo: u.email, subject: `Your order #${o.number} from ${shop.name} has shipped`, text: `Hi ${o.customer},\n\nGood news: your order #${o.number} from ${shop.name} is on its way.\n\nQuestions? Just reply to this email.` }));
      }
      const { results } = await env.DB.prepare("SELECT product_name, blank, color, sizes, qty, unit_cents, art_file_id FROM order_items WHERE order_id = ?").bind(o.id).all();
      return json({ order: { id: o.id, number: o.number, status: o.status, total_cents: o.total_cents, notes: o.notes, created_at: o.created_at, customer: o.customer, email: o.email, phone: o.phone, items: results.map((r) => ({ ...r, sizes: JSON.parse(r.sizes) })) } });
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
const LAUNCHED = false;
const PREVIEW_HASH = "a1fd047b0a23e0d3739d7cfc45181ca25f3ca275c8eb421141727953142a6460";
const MAIN_HOST = "inkasaurus.com";
const PREVIEW_COOKIE = "inka_preview";
function comingSoon() {
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Inkasaurus, coming soon</title><meta name="robots" content="noindex"><link rel="icon" type="image/svg+xml" href="/favicon.svg"><style>body{margin:0;min-height:100svh;display:grid;place-items:center;font:400 17px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;background:#f6f5f2;color:#17171b;text-align:center;padding:24px}main{max-width:440px}img{width:min(320px,80vw);height:auto}h1{font-size:30px;letter-spacing:-.03em;margin:28px 0 8px}p{color:#5e5b56;margin:0}</style></head><body><main><img src="/logo.svg" alt="Inkasaurus"><h1>Coming soon</h1><p>The all-in-one platform for print shops and apparel brands is almost ready.</p></main></body></html>`;
  return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}
async function previewGate(req, url) {
  if (LAUNCHED) return null;
  if (url.pathname === "/favicon.svg" || url.pathname === "/logo.svg") return null;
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

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    // One main address: send www and the old workers.dev address to inkasaurus.com
    if (url.hostname !== MAIN_HOST && url.hostname !== "localhost" && url.hostname !== "127.0.0.1" && (url.hostname === "www." + MAIN_HOST || url.hostname.endsWith(".workers.dev")) && (req.method === "GET" || req.method === "HEAD")) {
      return Response.redirect("https://" + MAIN_HOST + url.pathname + url.search, 301);
    }
    const gated = await previewGate(req, url);
    if (gated) return gated;
    if (url.pathname.startsWith("/api/")) {
      try { return await api(req, env, url.pathname, ctx); }
      catch (e) { console.error(e); return fail("Something went wrong on our side. Please try again.", 500); }
    }
    if (/^\/s\/[a-z0-9-]{2,44}\/?$/.test(url.pathname)) {
      const page = await env.ASSETS.fetch(new Request(new URL("/store", url), req));
      return new HTMLRewriter().on("head", { element(el) { el.prepend('<base href="/">', { html: true }); } }).transform(page);
    }
    return env.ASSETS.fetch(req);
  }
};
