# Beginner Engraving storefront

A Node.js/Express starter store with a product catalog, engraving gallery, custom-order request form with image upload, Stripe Checkout, signed webhook handling, SQLite order records, and a private admin page.

## Important before publishing
- This is a starter implementation, not a deployed or independently security-audited production store.
- Keep Stripe in **test mode** until an adult account owner has reviewed the store, tax/shipping/refund policies, and payment setup. Never put Stripe secret keys in browser code or commit them to Git.
- Use a Railway persistent Volume mounted at `/data`; set `DATA_DIR=/data`. Without persistent storage, SQLite orders and uploaded request images can be lost on redeploy.
- The admin page is password-protected, but for a public production store you should add CSRF protection, stronger session storage (Redis or a database-backed store), email notifications, backup/restore, privacy/terms/refund/shipping pages, and security review. Do not use the default example credentials.
- The custom request form stores submissions and optional images; it does not email them automatically.
- Gallery panels are placeholders. Replace with your own product photos before launch.

## Run locally
1. Install Node.js 20 or newer.
2. Copy `.env.example` to `.env` and fill in a long random `SESSION_SECRET` and a bcrypt password hash for the admin.
3. Run `npm install` then `npm start`.
4. Open `http://localhost:3000`.

Generate an admin password hash:

```bash
node -e "console.log(require('bcryptjs').hashSync('CHOOSE-A-LONG-UNIQUE-PASSWORD', 12))"
```

## Stripe test-mode setup
1. An adult account owner should obtain a **test-mode** secret key from the Stripe Dashboard.
2. Set `STRIPE_SECRET_KEY` as a Railway variable. Never add it to the frontend.
3. Add a Stripe webhook endpoint at `https://YOUR-DOMAIN/webhook/stripe` for `checkout.session.completed` and set its signing secret as `STRIPE_WEBHOOK_SECRET`.
4. Set `BASE_URL` to the actual public HTTPS Railway domain.
5. Test successful and cancelled checkout using Stripe's official test payment details. Verify the webhook created a paid order in the admin page.

## Railway deployment outline
1. Create a private GitHub repository and upload this project (excluding `.env`, `node_modules`, and `data`).
2. In Railway, create a project from that repository.
3. Add a persistent Volume mounted at `/data`.
4. Add variables: `NODE_ENV=production`, `DATA_DIR=/data`, `BASE_URL=https://beginner-engraving.up.railway.app`, `STRIPE_SECRET_KEY` (test key), `STRIPE_WEBHOOK_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD_HASH`, and a strong random `SESSION_SECRET`.
5. Deploy and check `/api/health`.
6. Configure the Stripe webhook as described above and verify an end-to-end test order.
7. Only connect the requested Railway domain after Railway confirms it is available for the project.

Railway, GitHub, and Stripe accounts/credentials are not included in this ZIP. This project has not been deployed or verified on a live URL.
