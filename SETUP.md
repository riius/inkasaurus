# Inkasaurus: setup

Everything runs on Cloudflare's free plan:

- **Cloudflare Pages** hosts the website (`public/` folder).
- **`public/_worker.js`** is the server code for sign-up, log-in, password reset and saving shops.
- **Cloudflare D1** is the database (`schema.sql`).

Until the database is connected, the site runs in **demo mode** (a yellow bar says so) and saves accounts only in the visitor's browser.

## One-time setup

### 1. Database

1. In the Cloudflare dashboard, open **Storage & databases > D1** and create a database named `inkasaurus`.
2. Open it, go to **Console**, paste everything from `schema.sql` and run it.

### 2. Website, deployed automatically from GitHub

1. Go to **Workers & Pages > Create application > Pages > Connect to Git**.
2. Pick the `inkasaurus` repository.
3. Build settings: leave **Framework preset** as None and the **Build command** empty, and set the **Build output directory** to `public`.
4. Click **Save and Deploy**.

From then on, every change pushed to the repository goes live by itself in about a minute.

### 3. Connect the database to the website

1. Open the Pages project and go to **Settings > Bindings > Add > D1 database bindings**.
2. Set **Variable name** to `DB` and choose the `inkasaurus` database.
3. Redeploy: under **Deployments**, open the latest one and choose **Retry deployment**. Bindings only take effect after a redeploy.

The yellow demo bar disappears once the database is connected.

### 4. Password-reset emails (optional, free)

1. Create a free account at resend.com and add your domain.
2. In the Pages project, go to **Settings > Variables and Secrets**:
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
