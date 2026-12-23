# Beginner Engraving

A small Express storefront for Beginner Engraving. The catalog currently includes Birdhouse ($25), Cutting Board ($35), Wood Sign ($20), and Shelf ($40), plus custom-order requests and a private admin page.

## Local setup

1. Install Node.js 20 or newer.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and set a strong random `SESSION_SECRET`, a private `ADMIN_USERNAME`, and a bcrypt `ADMIN_PASSWORD_HASH`.
4. Run `npm start` and open `http://localhost:3000`.

Generate a password hash locally with:

```sh
node -e "console.log(require('bcryptjs').hashSync('replace-with-a-long-unique-password', 12))"
```

Generate the session secret with:

```sh
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

## Railway preparation (not yet deployed)

- Create a persistent Railway Volume mounted at `/data`; set `DATA_DIR=/data`.
- Set `NODE_ENV=production`, `BASE_URL` to the exact HTTPS Railway domain, `SESSION_SECRET`, `ADMIN_USERNAME`, and `ADMIN_PASSWORD_HASH` as Railway Variables.
- Keep Stripe disabled until an adult account owner securely adds Stripe **test-mode** `sk_test_...` and `whsec_...` values as Railway Variables. Never commit secrets or paste them into chat. Configure the Stripe test webhook endpoint as `https://YOUR-DOMAIN/api/stripe/webhook` for `checkout.session.completed` and `checkout.session.expired`.
- Set `BASE_URL` to the actual generated domain; do not assume a preferred Railway subdomain is available.
- Use test cards only in Stripe test mode. Do not switch to live mode as part of this setup.

## Security notes

- Production startup fails closed if required admin/session/site variables are missing or invalid.
- SQLite database and sessions are stored under `DATA_DIR`; uploads are stored separately under `DATA_DIR/uploads` and are only served to an authenticated administrator.
- Admin sessions use a SQLite-backed session store, HttpOnly/Secure (production)/SameSite=Strict cookies, session regeneration after login, bcrypt password hashes, and login rate limiting.
- State-changing browser endpoints require the configured same-origin `Origin` header; request bodies and uploads are size-limited. Checkout prices are selected server-side, never trusted from the browser.
- Stripe webhook signatures are verified against the raw request body; duplicate completed events are handled idempotently. A return to the success page does not mark an order paid.
- Upload MIME type and extension checks are applied, but MIME headers can be spoofed. For a production store, add image magic-byte validation, malware scanning, privacy/retention policies, CSRF integration tests, monitoring, and a security review.
- No real engraving gallery photos are included; replace the clearly labeled sample gallery tiles with genuine product photos before launch.

## Current limitations

This is a starter storefront, not a production-certified commerce platform. No deployment, payment, webhook, email-notification, or end-to-end browser test has been performed by this repository alone. The store does not automatically fulfill orders. Adult oversight is required for payment account setup and business operations.
