# Inkasaurus: setup

Everything runs on Cloudflare's free plan:

- **Cloudflare Workers** hosts the website (`public/` folder), set up by `wrangler.jsonc`.
- **`public/_worker.js`** is the server code for sign-up, log-in, password reset and saving shops.
- **Cloudflare D1** is the database (`schema.sql`).

Until the database is connected, the site runs in **demo mode** (a yellow bar says so) and saves accounts only in the visitor's browser.

## One-time setup

### 1. Database (done)

The `inkasaurus` D1 database already exists in your Cloudflare account with all its tables, and `wrangler.jsonc` connects it to the site automatically. To recreate it somewhere else, create a D1 database and run `schema.sql` in its **Console**.

### 2. Website, deployed automatically from GitHub

1. In the Cloudflare dashboard, go to **Workers & Pages > Create application > Import a repository** (Connect to Git).
2. Pick `riius/inkasaurus`.
3. Name the project **inkasaurus**, which must match the name in `wrangler.jsonc`. Leave the build command empty and the deploy command as `npx wrangler deploy`.
4. Click **Deploy**.

From then on, every change pushed to the repository goes live by itself in about a minute. The site's address is shown at the top of the project (it ends in `workers.dev`).

The yellow "Demo mode" bar should not appear. If it does, the database isn't connected: check the project's **Settings > Bindings** for a D1 binding named `DB`.

### 4. Password-reset emails (optional, free)

1. Create a free account at resend.com and add your domain.
2. In the project, go to **Settings > Variables and Secrets**:
   - Add `RESEND_API_KEY` and select **Encrypt** so it's stored as a secret.
   - Add `MAIL_FROM`, for example `Inkasaurus <hello@yourdomain.com>`.
3. Redeploy.

Without this, everything else works, but reset links can't be emailed.

## How it's protected

- Passwords are stored only as salted PBKDF2 hashes, never in readable form.
- Log-in sessions use a secure, HttpOnly cookie, and the database stores only a hash of it.
- Repeated wrong passwords are slowed down, and requests from other websites are refused.
- Shop owners can change their store settings but never their plan status or trial dates.

## Next to build

1. Stripe subscriptions: turn the trial into a paid plan
2. Supplier catalog and products
3. Orders, proofs and the production board
