require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const Stripe = require('stripe');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = process.env.PORT || 3000;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL && !process.env.DATABASE_URL.includes('localhost') ? { rejectUnauthorized: false } : false });
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const uploadDir = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const products = [
  { id: 'birdhouse', name: 'Engraved Birdhouse', price: 2500, display: '$25.00', description: 'A handmade wooden birdhouse with a personalized engraving option.' },
  { id: 'cutting-board', name: 'Engraved Cutting Board', price: 3500, display: '$35.00', description: 'A wooden cutting board, customized with a name or short message.' },
  { id: 'wood-sign', name: 'Custom Wood Sign', price: 2000, display: '$20.00', description: 'A personalized wooden sign for your home, cabin, or gift.' },
  { id: 'shelf', name: 'Wood Shelf', price: 4000, display: '$40.00', description: 'A simple wooden shelf with optional custom engraving.' }
];

// Stripe requires the raw request body to verify webhook signatures.
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).send('Payments are not configured.');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET); }
  catch (err) { return res.status(400).send(`Webhook signature verification failed: ${err.message}`); }
  try {
    if (event.type === 'checkout.session.completed') {
      const s = event.data.object;
      await pool.query(`INSERT INTO orders (stripe_session_id, customer_email, amount_total, currency, status)
        VALUES ($1,$2,$3,$4,'paid') ON CONFLICT (stripe_session_id) DO UPDATE SET status='paid', updated_at=NOW()`,
        [s.id, s.customer_details?.email || s.customer_email || null, s.amount_total || 0, s.currency || 'usd']);
    }
    if (event.type === 'checkout.session.expired') {
      await pool.query(`UPDATE orders SET status='expired', updated_at=NOW() WHERE stripe_session_id=$1 AND status <> 'paid'`, [event.data.object.id]);
    }
    res.json({ received: true });
  } catch (err) { console.error('Webhook processing error:', err); res.status(500).send('Webhook processing failed.'); }
});

app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'", "https://js.stripe.com"], frameSrc: ["https://js.stripe.com", "https://hooks.stripe.com"], imgSrc: ["'self'", 'data:', 'https:'], styleSrc: ["'self'", "'unsafe-inline'"], connectSrc: ["'self'", 'https://api.stripe.com'] } } }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
if (!process.env.SESSION_SECRET) console.warn('WARNING: SESSION_SECRET is not configured. Set it before deployment.');
app.set('trust proxy', 1);
app.use(session({
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'development-only-change-this-secret',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: 8 * 60 * 60 * 1000 }
}));
app.use('/api/login', rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: true, legacyHeaders: false }));

const storage = multer.diskStorage({ destination: (_req, _file, cb) => cb(null, uploadDir), filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${path.extname(file.originalname).toLowerCase()}`) });
const artworkUpload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 }, fileFilter: (_req, file, cb) => cb(null, ['image/jpeg','image/png','image/webp'].includes(file.mimetype)) });

async function initDb() {
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
    id BIGSERIAL PRIMARY KEY, stripe_session_id TEXT UNIQUE NOT NULL, customer_email TEXT,
    amount_total INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
    status TEXT NOT NULL DEFAULT 'pending', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS custom_requests (
    id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, item TEXT NOT NULL,
    details TEXT NOT NULL, artwork_path TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
    const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
    await pool.query(`CREATE TABLE IF NOT EXISTS admins (email TEXT PRIMARY KEY, password_hash TEXT NOT NULL)`);
    await pool.query(`INSERT INTO admins(email,password_hash) VALUES($1,$2) ON CONFLICT(email) DO NOTHING`, [process.env.ADMIN_EMAIL.toLowerCase(), hash]);
  }
}
const requireAdmin = (req, res, next) => req.session?.admin ? next() : res.status(401).json({ error: 'Administrator login required.' });

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'beginner-engraving' }));
app.get('/api/products', (_req, res) => res.json(products.map(({ price, ...p }) => p)));
app.post('/api/custom-requests', artworkUpload.single('artwork'), async (req, res) => {
  const { name, email, item, details } = req.body;
  if (!name || !email || !item || !details) return res.status(400).json({ error: 'Please complete all required fields.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  try {
    await pool.query('INSERT INTO custom_requests(name,email,item,details,artwork_path) VALUES($1,$2,$3,$4,$5)', [name.slice(0,120), email.slice(0,200), item.slice(0,120), details.slice(0,2000), req.file?.filename || null]);
    res.json({ ok: true, message: 'Your request has been sent.' });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Could not save your request.' }); }
});
app.post('/api/checkout', async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Online checkout is not configured yet.' });
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  if (!items.length || items.length > 20) return res.status(400).json({ error: 'Your cart is empty or invalid.' });
  const counts = new Map();
  for (const item of items) {
    const product = products.find(p => p.id === item.id);
    const qty = Number(item.quantity);
    if (!product || !Number.isInteger(qty) || qty < 1 || qty > 10) return res.status(400).json({ error: 'Invalid cart item.' });
    counts.set(product.id, (counts.get(product.id) || 0) + qty);
  }
  const line_items = [...counts].map(([id, quantity]) => {
    const p = products.find(x => x.id === id);
    return { quantity, price_data: { currency: 'usd', unit_amount: p.price, product_data: { name: p.name, description: p.description } } };
  });
  const base = process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
  try {
    const checkout = await stripe.checkout.sessions.create({ mode: 'payment', line_items, billing_address_collection: 'auto', shipping_address_collection: { allowed_countries: ['US'] }, success_url: `${base}/success.html?session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${base}/?checkout=cancelled`, metadata: { store: 'beginner-engraving' } });
    await pool.query(`INSERT INTO orders(stripe_session_id,amount_total,currency,status) VALUES($1,$2,$3,'pending') ON CONFLICT(stripe_session_id) DO NOTHING`, [checkout.id, checkout.amount_total || 0, checkout.currency || 'usd']);
    res.json({ url: checkout.url });
  } catch (e) { console.error('Checkout error:', e); res.status(500).json({ error: 'Could not start checkout. Please try again.' }); }
});
app.post('/api/login', async (req, res) => {
  const email = String(req.body.email || '').toLowerCase();
  const password = String(req.body.password || '');
  try {
    const result = await pool.query('SELECT email,password_hash FROM admins WHERE email=$1', [email]);
    if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) return res.status(401).json({ error: 'Email or password is incorrect.' });
    req.session.regenerate(err => { if (err) return res.status(500).json({ error: 'Could not start session.' }); req.session.admin = result.rows[0].email; res.json({ ok: true }); });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Login is not available.' }); }
});
app.post('/api/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/admin/me', (req, res) => res.json({ authenticated: !!req.session?.admin, email: req.session?.admin || null }));
app.get('/api/admin/orders', requireAdmin, async (_req, res) => { const r = await pool.query('SELECT id,customer_email,amount_total,currency,status,created_at FROM orders ORDER BY created_at DESC LIMIT 200'); res.json(r.rows); });
app.get('/api/admin/requests', requireAdmin, async (_req, res) => { const r = await pool.query('SELECT id,name,email,item,details,artwork_path,created_at FROM custom_requests ORDER BY created_at DESC LIMIT 200'); res.json(r.rows); });
app.use('/uploads', requireAdmin, express.static(uploadDir));
app.use(express.static(path.join(__dirname, 'public')));
app.use((_req, res) => res.status(404).send('Page not found.'));

initDb().then(() => app.listen(PORT, () => console.log(`Beginner Engraving listening on ${PORT}`))).catch(err => { console.error('Database startup failed:', err); process.exit(1); });
