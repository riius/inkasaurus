# Inkasaurus

Print shop platform: website, sign-up and shop dashboard on Cloudflare Pages + D1.

- `public/` is the website Cloudflare serves. `public/_worker.js` is the server code for accounts and shops.
- `schema.sql` is the D1 database structure.
- `SETUP.md` covers the one-time Cloudflare setup.

Every push to `main` deploys automatically once the Pages project is connected to this repository.
