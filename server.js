'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const SQLiteStoreFactory = require('connect-sqlite3');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const Stripe = require('stripe');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

if (process.env.NODE_ENV === 'production') {
  const required = ['SESSION_SECRET', 'ADMIN_USERNAME', 'ADMIN_PASSWORD_HASH', 'BASE_URL'];
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) throw new Error(`Missing required production variables: ${missing.join(', ')}`);
  if (process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');
  if (!/^https:\/\//i.test(process.env.BASE_URL)) throw new Error('BASE_URL must use HTTPS in production.');
  if (!/^\$2[aby]\$\d\d\$/.test(process.env.ADMIN_PASSWORD_HASH)) throw new Error('ADMIN_PASSWORD_HASH must be a bcrypt hash.');
}
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const db = new Database(path.join(DATA_DIR, 'store.sqlite'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.exec(`
 CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, stripe_session_id TEXT UNIQUE NOT NULL,
  customer_email TEXT, amount_total INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
 CREATE TABLE IF NOT EXISTS custom_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL,
  item TEXT NOT NULL, details TEXT NOT NULL, artwork_path TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
 );
`);
const stripe = process.env.STRIPE_SECRET_KEY && /^sk_test_/.test(process.env.STRIPE_SECRET_KEY)
  ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const products = [
 { id:'birdhouse', name:'Engraved Birdhouse', price:2500, display:'$25.00', description:'A handmade wooden birdhouse with a personalized engraving option.' },
 { id:'cutting-board', name:'Engraved Cutting Board', price:3500, display:'$35.00', description:'A wooden cutting board, customized with a name or short message.' },
 { id:'wood-sign', name:'Custom Wood Sign', price:2000, display:'$20.00', description:'A personalized wooden sign for your home, cabin, or gift.' },
 { id:'shelf', name:'Wood Shelf', price:4000, display:'$40.00', description:'A simple wooden shelf with optional custom engraving.' }
];

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: { directives: {
 defaultSrc:["'self'"], scriptSrc:["'self'",'https://js.stripe.com'], frameSrc:["'self'",'https://js.stripe.com','https://hooks.stripe.com'], imgSrc:["'self'",'data:','https:'], styleSrc:["'self'", "'unsafe-inline'"], connectSrc:["'self'",'https://api.stripe.com'], objectSrc:["'none'"], upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
 } } }));
// Stripe signature verification needs the unparsed body; mount this before JSON parsing.
app.post('/api/stripe/webhook', express.raw({ type:'application/json', limit:'1mb' }), (req,res) => {
 if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET || !process.env.STRIPE_WEBHOOK_SECRET.startsWith('whsec_')) return res.status(503).send('Test payments are not fully configured.');
 let event;
 try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET); }
 catch (_) { return res.status(400).send('Invalid webhook signature.'); }
 try {
  if (event.type === 'checkout.session.completed') {
   const s = event.data.object;
   db.prepare(`INSERT INTO orders(stripe_session_id,customer_email,amount_total,currency,status) VALUES(?,?,?,?, 'paid')
    ON CONFLICT(stripe_session_id) DO UPDATE SET customer_email=excluded.customer_email,amount_total=excluded.amount_total,currency=excluded.currency,status='paid',updated_at=CURRENT_TIMESTAMP`)
    .run(s.id, s.customer_details?.email || s.customer_email || null, s.amount_total || 0, s.currency || 'usd');
  } else if (event.type === 'checkout.session.expired') {
   db.prepare("UPDATE orders SET status='expired',updated_at=CURRENT_TIMESTAMP WHERE stripe_session_id=? AND status<>'paid'").run(event.data.object.id);
  }
  return res.json({ received:true });
 } catch (e) { console.error('Webhook processing failed:', e.message); return res.status(500).send('Webhook processing failed.'); }
});
app.use(express.json({ limit:'1mb' }));
app.use(express.urlencoded({ extended:false, limit:'1mb' }));
const SQLiteStore = SQLiteStoreFactory(session);
app.use(session({
 store: new SQLiteStore({ db:'sessions.sqlite', dir:DATA_DIR, table:'sessions' }),
 name:'be.sid', secret:process.env.SESSION_SECRET || 'local-development-only-session-secret-change-me',
 resave:false, saveUninitialized:false, rolling:true,
 cookie:{ httpOnly:true, secure:process.env.NODE_ENV==='production', sameSite:'strict', maxAge:4*60*60*1000, path:'/' }
}));
const loginLimiter = rateLimit({ windowMs:15*60*1000, limit:6, standardHeaders:true, legacyHeaders:false, message:{error:'Too many sign-in attempts. Please wait and try again.'} });
const writeLimiter = rateLimit({ windowMs:15*60*1000, limit:20, standardHeaders:true, legacyHeaders:false });
// Reject cross-site browser writes. SameSite cookies are an additional CSRF defense.
function sameOrigin(req,res,next) {
 const origin = req.get('origin');
 if (!origin) return res.status(403).json({error:'Request origin is required.'});
 let expected;
 try { expected = new URL(BASE_URL).origin; } catch { return res.status(500).json({error:'Site URL is not configured.'}); }
 if (origin !== expected) return res.status(403).json({error:'Cross-origin request blocked.'});
 next();
}
const upload = multer({
 storage:multer.diskStorage({ destination:(_req,_file,cb)=>cb(null,UPLOAD_DIR), filename:(_req,file,cb)=>cb(null,`${crypto.randomUUID()}.${({ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp' })[file.mimetype] || 'bin'}`) }),
 limits:{fileSize:5*1024*1024, files:1},
 fileFilter:(_req,file,cb)=>cb(null,['image/jpeg','image/png','image/webp'].includes(file.mimetype))
});
const requireAdmin=(req,res,next)=>req.session?.admin===true?next():res.status(401).json({error:'Administrator login required.'});

app.get('/api/health',(_req,res)=>res.json({ok:true,service:'beginner-engraving',paymentsConfigured:!!stripe}));
app.get('/api/products',(_req,res)=>res.json(products.map(({price,...p})=>p)));
app.post('/api/custom-requests',sameOrigin,writeLimiter,(req,res)=>upload.single('artwork')(req,res,err=>{
 if (err) return res.status(400).json({error:'Image must be JPG, PNG, or WebP and no larger than 5 MB.'});
 const name=String(req.body.name||'').trim(), email=String(req.body.email||'').trim(), item=String(req.body.item||'Custom engraving').trim(), details=String(req.body.details||'').trim();
 if (!name||!email||!details||name.length>120||email.length>200||item.length>120||details.length>3000||! /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { if(req.file)fs.unlink(req.file.path,()=>{}); return res.status(400).json({error:'Please enter a valid name, email, item, and description.'}); }
 try { db.prepare('INSERT INTO custom_requests(name,email,item,details,artwork_path) VALUES(?,?,?,?,?)').run(name,email,item,details,req.file?.filename||null); res.json({ok:true,message:'Your request has been received.'}); }
 catch(e){if(req.file)fs.unlink(req.file.path,()=>{});console.error('Request save failed:',e.message);res.status(500).json({error:'Could not save your request.'});}
}));
app.post('/api/checkout',sameOrigin,writeLimiter,async(req,res)=>{
 if(!stripe)return res.status(503).json({error:'Stripe test-mode checkout is not configured yet.'});
 const product=products.find(p=>p.id===req.body.productId); if(!product)return res.status(400).json({error:'Choose a valid product.'});
 try {
  const checkout=await stripe.checkout.sessions.create({mode:'payment',payment_method_types:['card'],line_items:[{quantity:1,price_data:{currency:'usd',unit_amount:product.price,product_data:{name:product.name,description:product.description}}}],success_url:`${BASE_URL}/success.html`,cancel_url:`${BASE_URL}/#shop`,billing_address_collection:'auto',metadata:{product_id:product.id,store:'beginner-engraving'}});
  db.prepare("INSERT INTO orders(stripe_session_id,amount_total,currency,status) VALUES(?,?,?,'pending') ON CONFLICT(stripe_session_id) DO NOTHING").run(checkout.id,checkout.amount_total||product.price,checkout.currency||'usd');
  res.json({url:checkout.url});
 }catch(e){console.error('Checkout creation failed:',e.message);res.status(500).json({error:'Could not start checkout. Please try again.'});}
});
app.post('/api/login',loginLimiter,sameOrigin,async(req,res)=>{
 const username=String(req.body.username||''); const password=String(req.body.password||'');
 const expectedUser=process.env.ADMIN_USERNAME||''; const hash=process.env.ADMIN_PASSWORD_HASH||'';
 let valid=false; try { valid=!!expectedUser&&!!hash&&crypto.timingSafeEqual(Buffer.from(username),Buffer.from(expectedUser))&&await bcrypt.compare(password,hash); } catch { valid=false; }
 if(!valid)return res.status(401).json({error:'Username or password is incorrect.'});
 req.session.regenerate(err=>{if(err)return res.status(500).json({error:'Could not start secure session.'});req.session.admin=true;req.session.save(e=>e?res.status(500).json({error:'Could not save session.'}):res.json({ok:true}));});
});
app.post('/api/logout',sameOrigin,(req,res)=>req.session.destroy(err=>{res.clearCookie('be.sid',{path:'/'});res.json({ok:!err});}));
app.get('/api/admin/me',(req,res)=>res.json({authenticated:req.session?.admin===true}));
app.get('/api/admin/orders',requireAdmin,(_req,res)=>res.json(db.prepare('SELECT id,customer_email,amount_total,currency,status,created_at FROM orders ORDER BY created_at DESC LIMIT 200').all()));
app.get('/api/admin/requests',requireAdmin,(_req,res)=>res.json(db.prepare('SELECT id,name,email,item,details,artwork_path,created_at FROM custom_requests ORDER BY created_at DESC LIMIT 200').all()));
app.get('/uploads/:filename',requireAdmin,(req,res)=>{const filename=path.basename(req.params.filename);if(filename!==req.params.filename)return res.sendStatus(404);res.sendFile(path.join(UPLOAD_DIR,filename),err=>{if(err&&!res.headersSent)res.sendStatus(404);});});
app.use(express.static(PUBLIC_DIR,{dotfiles:'deny',index:'index.html',fallthrough:true}));
app.use((_req,res)=>res.status(404).send('Page not found.'));
const server=app.listen(PORT,'0.0.0.0',()=>console.log(`Beginner Engraving listening on ${PORT}`));
function shutdown(){server.close(()=>{db.close();process.exit(0);});setTimeout(()=>process.exit(1),10000).unref();}
process.on('SIGTERM',shutdown);process.on('SIGINT',shutdown);
