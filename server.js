require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { createClient } = require('@libsql/client');
const cloudinary = require('cloudinary').v2;
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const ecotrack = require('./ecotrack');
const findCommune = require('./ecotrack-communes');

const app = express();
const PORT = process.env.PORT || 3000;

// ============================================================
// 1) Middleware & Config
// ============================================================
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// 🔒 الملفات العامة فقط. لا تستعمل express.static على مجلد المشروع:
// فهو يحتوي env (مفاتيح قاعدة البيانات وCloudinary) وserver.js
// Vercel يحتفظ بنسخة من الصفحات قرب الزائر ويمسحها عند كل نشر جديد؛ المتصفح يتحقق دائماً من آخر نسخة
// ============================================================
// 1.b) الصفحات: العنوان والوصف والصورة التي تظهر في جوجل وعند مشاركة الرابط
// ============================================================
const PAGE_CACHE = 'public, max-age=0, must-revalidate, s-maxage=86400';
// صفحة المنتج فيها اسمه وسعره، فتتجدد نسختها كل 5 دقائق
const PRODUCT_CACHE = 'public, max-age=0, must-revalidate, s-maxage=300, stale-while-revalidate=86400';
const PAGE_IMAGE = /(res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/)/;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
const readPage = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8');
function siteOrigin(req) {
  const host = String(req.get('host') || '');
  return /^[\w.-]+(:\d+)?$/.test(host) ? `${req.protocol}://${host}` : '';
}
function fillHead(html, { title, description, url, image, wide, extra = '' }) {
  const meta = (property, content) => content ? `\n  <meta property="${property}" content="${escapeHtml(content)}">` : '';
  const set = (pattern, text) => { html = html.replace(pattern, (_, before, after) => before + escapeHtml(text) + after); };
  if (title) { set(/(<title>)[^<]*(<\/title>)/, title); set(/(<meta property="og:title" content=")[^"]*(">)/, title); }
  if (description) { set(/(<meta name="description" content=")[^"]*(">)/, description); set(/(<meta property="og:description" content=")[^"]*(">)/, description); }
  const tags = `  <link rel="canonical" href="${escapeHtml(url)}">` + meta('og:url', url) + meta('og:image', image)
    + (wide ? meta('og:image:width', '1200') + meta('og:image:height', '630') : '')
    + `\n  <meta name="twitter:card" content="${wide ? 'summary_large_image' : 'summary'}">${extra}\n`;
  return html.replace('</head>', () => `${tags}</head>`);
}

function sendHome(req, res) {
  const origin = siteOrigin(req);
  res.setHeader('Cache-Control', PAGE_CACHE);
  res.type('html').send(fillHead(readPage('index.html'), { url: `${origin}/`, image: `${origin}/api/image/logo` }));
}

// يُقرأ المنتج قبل إرسال الصفحة. إذا تأخرت قاعدة البيانات نرسل الصفحة العادية بدل أن ينتظر الزبون
async function readSharedProduct(id) {
  await ensureDB();
  const [list, settings] = await Promise.all([loadProducts('id = ? AND is_active = 1', [id]), readSettings(true)]);
  return { product: list[0] || null, storeName: settings.storeName || 'NOVA STORE' };
}
app.get('/product/:id(\\d+)', async (req, res) => {
  const html = readPage('product.html');
  let timer;
  try {
    const { product: p, storeName } = await Promise.race([
      readSharedProduct(Number(req.params.id)),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), 3000); })
    ]);
    if (!p) { // نفد أو حُذف: الصفحة تقول ذلك للزبون، وجوجل يزيلها من نتائجه
      res.setHeader('Cache-Control', 'no-cache');
      return res.status(404).type('html').send(html);
    }
    const url = `${siteOrigin(req)}/product/${p.id}`;
    // المنتج العادي صوره في ألوانه، والطقم صوره في أطقمه
    const images = [...new Set((p.isSet ? p.combos : p.colors).flatMap(c => c.images || []))].filter(u => /^https?:\/\//.test(u) && !isVideoUrl(u));
    const wide = PAGE_IMAGE.test(images[0] || '');
    const price = Number(p.price) || 0;
    const description = [
      `${p.name} بسعر ${price.toLocaleString('en-US')} د.ج`,
      cleanText(p.description, 160), p.ages.length ? `الأعمار: ${p.ages.join('، ')}` : '',
      'الدفع عند الاستلام، والتوصيل إلى المنزل أو الوكالة'
    ].filter(Boolean).join('. ') + '.';
    const data = {
      '@context': 'https://schema.org', '@type': 'Product', name: p.name, description, image: images.slice(0, 6), url,
      offers: { '@type': 'Offer', url, price, priceCurrency: 'DZD', availability: 'https://schema.org/InStock' }
    };
    res.setHeader('Cache-Control', PRODUCT_CACHE);
    res.type('html').send(fillHead(html, {
      title: `${p.name} | ${storeName}`, description, url, wide,
      // صورة عريضة كما تطلبها فيسبوك وواتساب، والقطعة كاملة بداخلها
      image: wide ? images[0].replace(PAGE_IMAGE, '$1f_jpg,q_auto,c_pad,b_auto,w_1200,h_630/$2') : images[0],
      extra: `\n  <script type="application/ld+json">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`
    }));
  } catch (err) {
    console.warn('product page:', err.message);
    res.setHeader('Cache-Control', 'no-cache');
    res.type('html').send(html);
  } finally { clearTimeout(timer); }
});

app.get('/robots.txt', (req, res) => {
  res.setHeader('Cache-Control', PAGE_CACHE);
  res.type('text/plain').send(`User-agent: *\nAllow: /\n\nSitemap: ${siteOrigin(req)}/sitemap.xml\n`);
});
app.get('/sitemap.xml', async (req, res) => {
  try {
    await ensureDB();
    const origin = siteOrigin(req);
    const rows = (await db.execute('SELECT id, updated_at FROM products WHERE is_active = 1 ORDER BY id DESC')).rows;
    const line = (loc, date) => `  <url><loc>${escapeHtml(origin + loc)}</loc>${date ? `<lastmod>${date}</lastmod>` : ''}</url>`;
    const day = (value) => /^\d{4}-\d{2}-\d{2}/.exec(String(value || ''))?.[0];
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate, s-maxage=3600');
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[line('/'), ...rows.map(r => line(`/product/${r.id}`, day(r.updated_at)))].join('\n')}\n</urlset>\n`);
  } catch (err) { res.status(503).type('text/plain').send('Unavailable'); }
});

// روابط نظيفة: / و /product/33 و /admin
app.get('/', sendHome);
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'admin.html'), { headers: { 'Cache-Control': PAGE_CACHE } }));
// الروابط القديمة (التي أُرسلت للزبائن أو حُفظت) تتحول إلى الجديدة مع بقاء باقي العنوان كما هو
app.get(['/index.html', '/product.html', '/admin.html', '/product'], (req, res) => {
  const page = req.path.toLowerCase().replace(/^\/|\.html|\/$/g, '');
  const params = new URLSearchParams(req.url.split('?')[1] || '');
  let target = page === 'admin' ? '/admin' : '/';
  if (page === 'product' && /^\d+$/.test(params.get('id') || '')) {
    target = `/product/${params.get('id')}`;
    params.delete('id');
  }
  const rest = params.toString();
  res.setHeader('Cache-Control', 'no-cache');
  res.redirect(301, target + (rest ? `?${rest}` : ''));
});

const PUBLIC_FILES = {
  '/store.js': path.join(__dirname, 'store.js'),
  '/store.css': path.join(__dirname, 'store.css')
};
app.get(Object.keys(PUBLIC_FILES), (req, res) => {
  const file = PUBLIC_FILES[req.path.toLowerCase().replace(/\/$/, '')];
  if (!file) return res.status(404).send('File not found');
  res.sendFile(file, { headers: { 'Cache-Control': PAGE_CACHE } });
});

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const db = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});

// ============================================================
// ✅ دالة إصلاح المراجع المعطوبة إلى _old
// ============================================================
async function sanitizeStaleOldRefs() {
  console.log('🧹 Sanitizing stale _old references...');
  try { await db.execute('PRAGMA foreign_keys=OFF'); } catch (_) {}

  try {
    const all = await db.execute(
      "SELECT type, name, sql FROM sqlite_master WHERE sql LIKE '%\\_old%' ESCAPE '\\'"
    );
    if (all.rows.length > 0) {
      console.log(`⚠️ Found ${all.rows.length} object(s) with _old reference:`);
      for (const r of all.rows) console.log(`   [${r.type}] ${r.name}`);
    } else {
      console.log('   ✓ No _old references in schema');
    }
  } catch (e) { console.error('   diagnostic failed:', e.message); }

  try {
    const unsafe = await db.execute(
      "SELECT type, name FROM sqlite_master WHERE type IN ('trigger','view','index') AND sql LIKE '%\\_old%' ESCAPE '\\'"
    );
    for (const r of unsafe.rows) {
      try {
        if (r.type === 'trigger') await db.execute(`DROP TRIGGER IF EXISTS "${r.name}"`);
        else if (r.type === 'view') await db.execute(`DROP VIEW IF EXISTS "${r.name}"`);
        else if (r.type === 'index') await db.execute(`DROP INDEX IF EXISTS "${r.name}"`);
        console.log(`🧹 Dropped ${r.type}: ${r.name}`);
      } catch (e) { console.error(`   Drop ${r.name}:`, e.message); }
    }
  } catch (e) {}

  try {
    const tables = await db.execute(
      "SELECT name, sql FROM sqlite_master WHERE type='table' AND sql LIKE '%\\_old%' ESCAPE '\\'"
    );
    for (const t of tables.rows) {
      if (t.name.endsWith('_old')) continue;
      console.log(`🔧 Rebuilding "${t.name}"...`);

      const ON_CLAUSE = '(?:\\s+ON\\s+(?:DELETE|UPDATE)\\s+(?:CASCADE|SET\\s+NULL|SET\\s+DEFAULT|RESTRICT|NO\\s+ACTION))?';
      const fkStandalone = new RegExp(
        `,\\s*FOREIGN\\s+KEY\\s*\\([^)]*\\)\\s*REFERENCES\\s+["']?\\w+_old["']?\\s*\\([^)]*\\)${ON_CLAUSE}`, 'gi'
      );
      const fkInline = new RegExp(
        `\\s+REFERENCES\\s+["']?\\w+_old["']?\\s*\\([^)]*\\)${ON_CLAUSE}`, 'gi'
      );

      let cleaned = t.sql.replace(fkStandalone, '').replace(fkInline, '');

      if (/_old/i.test(cleaned)) {
        console.log(`   ⚠️ Fallback: removing ALL FKs from "${t.name}"`);
        cleaned = t.sql.replace(
          /,\s*FOREIGN\s+KEY\s*\([^)]*\)\s*REFERENCES\s+[^,()]+(?:\s*\([^)]*\))?(?:\s+ON\s+(?:DELETE|UPDATE)\s+(?:CASCADE|SET\s+NULL|SET\s+DEFAULT|RESTRICT|NO\s+ACTION))?/gi, ''
        );
      }

      cleaned = cleaned.replace(/,\s*\)/g, ')');

      if (cleaned === t.sql) {
        console.log(`   ⚠️ No removable FK found — skipping`);
        continue;
      }

      const tmpName = `__san_${t.name}_${Date.now()}`;
      const nameEsc = t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const newSql = cleaned.replace(
        new RegExp(`CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?["'\`]?${nameEsc}["'\`]?`, 'i'),
        `CREATE TABLE "${tmpName}"`
      );

      try {
        await db.execute(`DROP TABLE IF EXISTS "${tmpName}"`);
        await db.execute(newSql);

        const oc = await db.execute(`PRAGMA table_info("${t.name}")`);
        const nc = await db.execute(`PRAGMA table_info("${tmpName}")`);
        const oldNames = oc.rows.map(c => c.name);
        const newNames = nc.rows.map(c => c.name);
        const shared = oldNames.filter(n => newNames.includes(n));

        if (shared.length > 0) {
          const cols = shared.map(c => `"${c}"`).join(', ');
          await db.execute(`INSERT INTO "${tmpName}" (${cols}) SELECT ${cols} FROM "${t.name}"`);
        }

        await db.execute(`DROP TABLE "${t.name}"`);
        await db.execute(`ALTER TABLE "${tmpName}" RENAME TO "${t.name}"`);
        console.log(`   ✅ Rebuilt "${t.name}"`);
      } catch (e) {
        console.error(`   ❌ Rebuild failed:`, e.message);
        try { await db.execute(`DROP TABLE IF EXISTS "${tmpName}"`); } catch (_) {}
      }
    }
  } catch (e) { console.error('   table rebuild:', e.message); }

  try {
    const oldTables = await db.execute(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%\\_old' ESCAPE '\\'"
    );
    for (const r of oldTables.rows) {
      try {
        await db.execute(`DROP TABLE IF EXISTS "${r.name}"`);
        console.log(`🧹 Dropped orphan _old table: ${r.name}`);
      } catch (e) { console.error(`   Drop ${r.name}:`, e.message); }
    }
  } catch (e) {}

  try { await db.execute('PRAGMA foreign_keys=ON'); } catch (_) {}
  console.log('✅ Sanitization complete');
}

// ============================================================
// 2) Database Init
// ============================================================
// تجهيز الجداول يتطلب مئات الأوامر، لذلك يُنفَّذ مرة واحدة لكل إصدار وليس عند كل تشغيل.
// ⚠️ ارفع هذا الرقم كلما أضفت جدولاً أو عموداً جديداً في initDB
const SCHEMA_VERSION = 5;

async function runBatch(statements) {
  if (statements.length) await db.batch(statements, 'write');
}

async function initDB() {
  try {
    const v = await db.execute('SELECT version FROM schema_meta WHERE id = 1');
    if (v.rows.length && Number(v.rows[0].version) >= SCHEMA_VERSION) {
      console.log('✅ Database & Tables are ready! 🚀');
      return;
    }
  } catch (_) { /* أول تشغيل: الجدول غير موجود بعد */ }

  console.log('🔄 Initializing database...');
  await db.execute('SELECT 1'); // إن كانت قاعدة البيانات غير متاحة نتوقف هنا ونعيد المحاولة لاحقاً
  await sanitizeStaleOldRefs();

  try {
    const oldCheck = await db.execute(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='products'"
    );
    if (oldCheck.rows.length > 0 && oldCheck.rows[0].sql.includes('title TEXT')) {
      console.log('⚠️ Old products table detected → dropping...');
      await db.execute('DROP TABLE IF EXISTS products');
    }
  } catch (_) {}

  try {
    const check = await db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='delivery_prices'");
    if (check.rows.length > 0 && (check.rows[0].sql.includes("'express'") || check.rows[0].sql.includes("is_default") || !check.rows[0].sql.includes("wilaya TEXT NOT NULL"))) {
      console.log('🔄 Rebuilding delivery_prices...');
      await db.execute('DROP TABLE IF EXISTS delivery_prices');
    }
  } catch (e) { console.error('delivery_prices migration error:', e.message); }

  try {
    const check = await db.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'");
    if (check.rows.length > 0 && check.rows[0].sql.includes("'manager'")) {
      console.log('🔄 Migrating users table (removing manager role)...');
      await db.execute('PRAGMA foreign_keys=off');
      await db.execute('DROP TABLE IF EXISTS users_new');
      await db.execute(`CREATE TABLE users_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        email TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        full_name TEXT,
        role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin','staff')),
        is_active INTEGER NOT NULL DEFAULT 1,
        last_login_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      await db.execute(`INSERT INTO users_new (id, username, email, password_hash, full_name, role, is_active, last_login_at, created_at, updated_at)
        SELECT id, username, email, password_hash, full_name,
        CASE WHEN role = 'manager' THEN 'staff' ELSE role END,
        is_active, last_login_at, created_at, updated_at FROM users`);
      await db.execute('DROP TABLE users');
      await db.execute('ALTER TABLE users_new RENAME TO users');
      await db.execute('PRAGMA foreign_keys=on');
      console.log('✅ users table migrated');
    }
  } catch (e) { console.error('users migration error:', e.message); }

  const tables = [
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT,
      role TEXT NOT NULL DEFAULT 'staff' CHECK(role IN ('admin','staff')),
      is_active INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      token TEXT NOT NULL UNIQUE,
      ip_address TEXT,
      user_agent TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      phone2 TEXT,
      email TEXT,
      password_hash TEXT,
      wilaya TEXT NOT NULL,
      municipality TEXT NOT NULL,
      address TEXT NOT NULL,
      total_orders INTEGER NOT NULL DEFAULT 0,
      total_spent REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      slug TEXT UNIQUE,
      category TEXT NOT NULL,
      category_label TEXT NOT NULL,
      gender TEXT NOT NULL DEFAULT 'both' CHECK(gender IN ('girls','boys','both')),
      price REAL NOT NULL CHECK(price >= 0),
      old_price REAL,
      badge TEXT,
      badge_type TEXT DEFAULT 'new',
      badge_color TEXT DEFAULT '#feca57',
      badge_color_name TEXT DEFAULT 'أصفر فاتح',
      description TEXT,
      stock_quantity INTEGER NOT NULL DEFAULT 0,
      track_stock INTEGER NOT NULL DEFAULT 0,
      hidden_by_stock INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_set INTEGER NOT NULL DEFAULT 0,
      views_count INTEGER NOT NULL DEFAULT 0,
      sales_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS product_colors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      hex TEXT NOT NULL DEFAULT '#cccccc',
      combo_name TEXT,
      part_label TEXT,
      combo_available_ages TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS product_color_images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      color_id INTEGER NOT NULL,
      media_url TEXT NOT NULL,
      media_type TEXT NOT NULL DEFAULT 'image' CHECK(media_type IN ('image','video')),
      is_main INTEGER NOT NULL DEFAULT 0,
      pose TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (color_id) REFERENCES product_colors(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS product_ages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      age_label TEXT NOT NULL,
      stock_quantity INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS product_details (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      detail_text TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT NOT NULL UNIQUE,
      customer_id INTEGER,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      phone1 TEXT NOT NULL,
      phone2 TEXT,
      wilaya TEXT NOT NULL,
      municipality TEXT NOT NULL,
      address TEXT NOT NULL,
      client_ref TEXT,
      delivery_method TEXT NOT NULL DEFAULT 'home' CHECK(delivery_method IN ('home','agency')),
      delivery_cost REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      discount REAL NOT NULL DEFAULT 0,
      coupon_code TEXT,
      total REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','out_for_delivery','delivered','cancelled')),
      notes TEXT,
      admin_notes TEXT,
      tracking_number TEXT,
      shipping_status TEXT,
      shipping_raw TEXT,
      shipping_checked_at TEXT,
      shipping_notified TEXT,
      shipping_sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      product_id INTEGER,
      product_name TEXT NOT NULL,
      color_name TEXT,
      color_hex TEXT,
      age_label TEXT,
      quantity INTEGER NOT NULL DEFAULT 1 CHECK(quantity > 0),
      unit_price REAL NOT NULL,
      total_price REAL NOT NULL,
      product_image TEXT,
      stock_deducted INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS order_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL,
      status TEXT NOT NULL,
      changed_by_user_id INTEGER,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
      FOREIGN KEY (changed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS theme_colors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color_value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS delivery_prices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      delivery_type TEXT NOT NULL CHECK(delivery_type IN ('home','agency')),
      wilaya TEXT NOT NULL,
      price REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(delivery_type, wilaya)
    )`,
    `CREATE TABLE IF NOT EXISTS wilayas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code INTEGER UNIQUE,
      name TEXT NOT NULL UNIQUE
    )`,
    `CREATE TABLE IF NOT EXISTS municipalities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      wilaya_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      FOREIGN KEY (wilaya_id) REFERENCES wilayas(id) ON DELETE CASCADE,
      UNIQUE(wilaya_id, name)
    )`,
    `CREATE TABLE IF NOT EXISTS wishlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER,
      session_token TEXT,
      product_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )`,
    `CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      customer_id INTEGER,
      customer_name TEXT NOT NULL,
      rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      comment TEXT,
      is_approved INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS coupons (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      type TEXT NOT NULL CHECK(type IN ('percent','fixed')),
      value REAL NOT NULL,
      min_order_amount REAL DEFAULT 0,
      max_uses INTEGER,
      used_count INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS carts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER,
      session_token TEXT,
      product_id INTEGER NOT NULL,
      color_id INTEGER,
      age_label TEXT,
      quantity INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (color_id) REFERENCES product_colors(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      message TEXT,
      is_read INTEGER NOT NULL DEFAULT 0,
      related_order_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (related_order_id) REFERENCES orders(id) ON DELETE SET NULL
    )`,
    `CREATE TABLE IF NOT EXISTS deleted_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_type TEXT NOT NULL,
      item_id TEXT NOT NULL,
      item_name TEXT,
      item_data TEXT NOT NULL,
      deleted_by_user_id INTEGER,
      deleted_by_username TEXT,
      deleted_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      description TEXT,
      data TEXT NOT NULL,
      item_counts TEXT,
      created_by_user_id INTEGER,
      created_by_username TEXT,
      is_auto INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS error_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      error_type TEXT,
      endpoint TEXT,
      method TEXT,
      error_message TEXT,
      error_stack TEXT,
      user_username TEXT,
      request_body TEXT,
      ip_address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT,
      action TEXT,
      details TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`
  ];

  let schemaOk = true;
  for (const sql of tables) {
    try { await db.execute(sql); }
    catch (err) { schemaOk = false; console.error('❌ Table creation error:', err.message); }
  }

  try {
    const cols = await db.execute("PRAGMA table_info(orders)");
    const names = cols.rows.map(r => r.name);
    if (!names.includes('tracking_number')) {
      await db.execute('ALTER TABLE orders ADD COLUMN tracking_number TEXT');
      console.log('✅ Added tracking_number column to orders');
    }
    if (!names.includes('shipping_status')) {
      await db.execute('ALTER TABLE orders ADD COLUMN shipping_status TEXT');
      console.log('✅ Added shipping_status column to orders');
    }
  } catch (e) { console.error('orders migration error:', e.message); }

  // ✅ أعمدة المخزون ووضعيات الصور (تُضاف لقواعد البيانات الموجودة دون المساس ببياناتها)
  const newColumns = [
    ['products', 'track_stock', 'INTEGER NOT NULL DEFAULT 0'],
    ['products', 'hidden_by_stock', 'INTEGER NOT NULL DEFAULT 0'],
    ['order_items', 'stock_deducted', 'INTEGER NOT NULL DEFAULT 0'],
    ['product_color_images', 'pose', 'TEXT'],
    ['orders', 'client_ref', 'TEXT'],
    ['orders', 'shipping_raw', 'TEXT'],
    ['orders', 'shipping_checked_at', 'TEXT'],
    ['orders', 'shipping_notified', 'TEXT'],
    ['orders', 'shipping_sent_at', 'TEXT']
  ];
  for (const [table, column, type] of newColumns) {
    try {
      const cols = await db.execute(`PRAGMA table_info(${table})`);
      if (cols.rows.some(c => c.name === column)) continue;
      await runBatch([
        `ALTER TABLE ${table} ADD COLUMN ${column} ${type}`,
        // الطلبات التي وصلت أو رجعت قبل هذه الميزة لا نرسل عنها رسائل متأخرة
        ...(column === 'shipping_notified' ? ['UPDATE orders SET shipping_notified = shipping_status'] : [])
      ]);
      console.log(`✅ Added ${column} column to ${table}`);
    } catch (e) { schemaOk = false; console.error(`${table}.${column} migration error:`, e.message); }
  }

  try {
    await db.execute("DELETE FROM delivery_prices WHERE delivery_type = 'express'");
  } catch(e) {}

  const indexes = [
    `CREATE INDEX IF NOT EXISTS idx_sessions_token         ON sessions(token)`,
    `CREATE INDEX IF NOT EXISTS idx_sessions_user          ON sessions(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_customers_phone        ON customers(phone)`,
    `CREATE INDEX IF NOT EXISTS idx_products_category      ON products(category)`,
    `CREATE INDEX IF NOT EXISTS idx_products_gender        ON products(gender)`,
    `CREATE INDEX IF NOT EXISTS idx_product_colors_product ON product_colors(product_id)`,
    `CREATE INDEX IF NOT EXISTS idx_pci_color              ON product_color_images(color_id)`,
    `CREATE INDEX IF NOT EXISTS idx_product_ages_product   ON product_ages(product_id)`,
    `CREATE INDEX IF NOT EXISTS idx_product_details_product ON product_details(product_id)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_status          ON orders(status)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_customer        ON orders(customer_id)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_phone           ON orders(phone1)`,
    `CREATE INDEX IF NOT EXISTS idx_orders_created         ON orders(created_at)`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_client_ref ON orders(client_ref)`,
    `CREATE INDEX IF NOT EXISTS idx_order_items_order      ON order_items(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_order_items_product    ON order_items(product_id)`,
    `CREATE INDEX IF NOT EXISTS idx_osh_order              ON order_status_history(order_id)`,
    `CREATE INDEX IF NOT EXISTS idx_municipalities_wilaya  ON municipalities(wilaya_id)`,
    `CREATE INDEX IF NOT EXISTS idx_wishlist_customer      ON wishlist(customer_id)`,
    `CREATE INDEX IF NOT EXISTS idx_reviews_product        ON reviews(product_id)`,
    `CREATE INDEX IF NOT EXISTS idx_notifications_user     ON notifications(user_id)`,
    `CREATE INDEX IF NOT EXISTS idx_delivery_type_wilaya   ON delivery_prices(delivery_type, wilaya)`,
    `CREATE INDEX IF NOT EXISTS idx_deleted_items_type     ON deleted_items(item_type)`,
    `CREATE INDEX IF NOT EXISTS idx_deleted_items_date     ON deleted_items(deleted_at)`,
    `CREATE INDEX IF NOT EXISTS idx_backups_date           ON backups(created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_error_logs_created     ON error_logs(created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_error_logs_type        ON error_logs(error_type)`,
  ];
  for (const sql of indexes) {
    try { await db.execute(sql); } catch (err) { console.error('Index err:', err.message); }
  }

  const wilayasList = [
    [1,'أدرار'],[2,'الشلف'],[3,'الأغواط'],[4,'أم البواقي'],[5,'باتنة'],
    [6,'بجاية'],[7,'بسكرة'],[8,'بشار'],[9,'البليدة'],[10,'البويرة'],
    [11,'تمنراست'],[12,'تبسة'],[13,'تلمسان'],[14,'تيارت'],[15,'تيزي وزو'],
    [16,'الجزائر'],[17,'الجلفة'],[18,'جيجل'],[19,'سطيف'],[20,'سعيدة'],
    [21,'سكيكدة'],[22,'سيدي بلعباس'],[23,'عنابة'],[24,'قالمة'],[25,'قسنطينة'],
    [26,'المدية'],[27,'مستغانم'],[28,'المسيلة'],[29,'معسكر'],[30,'ورقلة'],
    [31,'وهران'],[32,'البيض'],[33,'إليزي'],[34,'برج بوعريريج'],[35,'بومرداس'],
    [36,'الطارف'],[37,'تندوف'],[38,'تيسمسيلت'],[39,'الوادي'],[40,'خنشلة'],
    [41,'سوق أهراس'],[42,'تيبازة'],[43,'ميلة'],[44,'عين الدفلى'],[45,'النعامة'],
    [46,'عين تموشنت'],[47,'غرداية'],[48,'غليزان'],[49,'تيميمون'],[50,'برج باجي مختار'],
    [51,'أولاد جلال'],[52,'بني عباس'],[53,'عين صالح'],[54,'عين قزام'],[55,'تقرت'],
    [56,'جانت'],[57,'المغير'],[58,'المنيعة'],
  ];
  try {
    await runBatch(wilayasList.map(([code, name]) => ({
      sql: 'INSERT OR IGNORE INTO wilayas (code, name) VALUES (?, ?)', args: [code, name]
    })));
  } catch (e) { schemaOk = false; console.error('❌ wilayas seed error:', e.message); }

  const municipalitiesByWilaya = {
    1:  ['أدرار'],
    2:  ['الشلف', 'تنس'],
    3:  ['الأغواط', 'أفلو'],
    4:  ['أم البواقي', 'عين البيضاء', 'عين فكرون', 'عين مليلة'],
    5:  ['باتنة', 'بريكة'],
    6:  ['بجاية', 'القصر', 'خراطة'],
    7:  ['بسكرة'],
    8:  ['بشار'],
    9:  ['البليدة', 'بني مراد', 'بوفاريك', 'بوعينان', 'موزاية', 'أولاد يحيى'],
    10: ['البويرة', 'الأخضرية'],
    11: ['تمنراست'],
    12: ['تبسة', 'بئر العاتر', 'الونزة'],
    13: ['تلمسان', 'منصورة', 'سيدي عبدلي'],
    14: ['تيارت', 'فرندة', 'قصر الشلالة'],
    15: ['تيزي وزو', 'عزازقة'],
    16: ['الجزائر', 'باب الزوار', 'بابا حسن', 'براقي', 'بئر مراد رايس', 'بئر توتة', 'بئر خادم', 'برج البحري', 'شراقة', 'جسر قسنطينة', 'درارية', 'حسين داي', 'القبة', 'الرغاية', 'زرالدة', 'الكاليتوس'],
    17: ['الجلفة', 'عين وسارة'],
    18: ['جيجل', 'الميلية'],
    19: ['سطيف', 'عين ولمان', 'العلمة'],
    20: ['سعيدة'],
    21: ['سكيكدة', 'عزابة', 'القل', 'الحروش'],
    22: ['سيدي بلعباس'],
    23: ['عنابة', 'البوني'],
    24: ['قالمة'],
    25: ['قسنطينة', 'الخروب'],
    26: ['المدية'],
    27: ['مستغانم', 'سيدي لخضر'],
    28: ['المسيلة', 'بوسعادة'],
    29: ['معسكر', 'المحمدية'],
    30: ['ورقلة', 'حاسي مسعود'],
    31: ['وهران', 'بئر الجير', 'سيدي الشحمي'],
    32: ['البيض'],
    33: ['إليزي'],
    34: ['برج بوعريريج', 'رأس الوادي'],
    35: ['بومرداس', 'برج منايل', 'أولاد موسى', 'دلس'],
    36: ['الطارف'],
    37: ['تندوف'],
    38: ['تيسمسيلت'],
    39: ['الوادي'],
    40: ['خنشلة'],
    41: ['سوق أهراس'],
    42: ['تيبازة'],
    43: ['ميلة'],
    44: ['عين الدفلى'],
    45: ['النعامة'],
    46: ['عين تموشنت'],
    47: ['غرداية'],
    48: ['غليزان'],
    49: ['تيميمون'],
    50: ['برج باجي مختار'],
    51: ['أولاد جلال'],
    52: ['بني عباس'],
    53: ['عين صالح'],
    54: ['عين قزام'],
    55: ['تقرت'],
    56: ['جانت'],
    57: ['المغير', 'سيدي عمران'],
    58: ['المنيعة'],
  };

  try {
    await runBatch(Object.entries(municipalitiesByWilaya).flatMap(([code, names]) => names.map(name => ({
      sql: 'INSERT OR IGNORE INTO municipalities (wilaya_id, name) SELECT id, ? FROM wilayas WHERE code = ?',
      args: [name, parseInt(code, 10)]
    }))));
  } catch (e) { schemaOk = false; console.error('❌ municipalities seed error:', e.message); }

  for (const [name, value] of [
    ['primary', '#ff6b81'],
    ['primaryDark', '#e8556d'],
    ['secondary', '#6c5ce7'],
    ['accent', '#feca57'],
  ]) {
    try {
      await db.execute({
        sql: 'INSERT OR IGNORE INTO theme_colors (name, color_value) VALUES (?, ?)',
        args: [name, value]
      });
    } catch (_) {}
  }

  const settingsSeeds = [
    ['storeName', 'NOVA STORE'],
    ['phone', ''],
    ['email', ''],
    ['address', ''],
    ['facebook', '#'], ['instagram', '#'], ['tiktok', '#'], ['whatsapp', '#'],
    ['topBarText', 'توصيل لجميع الولايات | الدفع عند الاستلام '],
    ['searchPlaceholder', 'ابحث عن ملابس، أحذية، إكسسوارات...'],
    ['footerCopyright', '© NOVA STORE - جميع الحقوق محفوظة'],
    ['telegramBotToken', ''],
    ['telegramChatId', ''],
    ['telegramExtraChatIds', '[]'],
    ['logo', ''],
    ['ecotrackToken', ''],
  ];
  for (const [k, v] of settingsSeeds) {
    try {
      await db.execute({
        sql: 'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)',
        args: [k, v]
      });
    } catch (_) {}
  }

  // بيانات وهمية كانت تُزرع في النسخ القديمة وتظهر للزبائن كأنها حقيقية
  try {
    await db.execute("UPDATE settings SET value = '' WHERE (key = 'phone' AND value = '0550 00 00 00') OR (key = 'email' AND value = 'contact@babyshop.dz')");
  } catch (_) {}

  if (schemaOk) {
    await db.execute('CREATE TABLE IF NOT EXISTS schema_meta (id INTEGER PRIMARY KEY, version INTEGER NOT NULL)');
    await db.execute({
      sql: 'INSERT INTO schema_meta (id, version) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version',
      args: [SCHEMA_VERSION]
    });
  }
  console.log('✅ Database & Tables are ready! 🚀');
}

// كل طلبات /api تنتظر جاهزية الجداول؛ وإن فشل التجهيز يُعاد مع الطلب التالي
let dbReady = null;
function ensureDB() {
  if (!dbReady) dbReady = initDB().catch(err => { dbReady = null; throw err; });
  return dbReady;
}
app.use('/api', async (req, res, next) => {
  try { await ensureDB(); next(); }
  catch (err) {
    console.error('❌ Database unavailable:', err.message);
    res.status(503).json({ error: 'قاعدة البيانات غير متاحة حالياً، حاول بعد لحظات' });
  }
});

// ============================================================
// 3) Helpers
// ============================================================
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

// SQLite يحفظ الوقت بتوقيت UTC دون علامة ("2026-01-01 10:00:00")، فنضيفها حتى لا ينقص الوقت ساعة في المتصفح
function toIso(value) {
  if (!value) return value;
  const text = String(value);
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? text.replace(' ', 'T') + 'Z' : text;
}

// 🔒 لا نحفظ كلمات المرور أو التوكنات أو الملفات داخل سجل الأخطاء
function redactBody(body) {
  return JSON.stringify(body, (key, value) => {
    if (/password|token/i.test(key)) return '[مخفي]';
    if (typeof value === 'string' && value.startsWith('data:')) return '[ملف]';
    return value;
  });
}

async function logAction(username, action, details) {
  try {
    await db.execute({
      sql: 'INSERT INTO audit_logs (username, action, details) VALUES (?, ?, ?)',
      args: [username, action, details]
    });
  } catch (e) { console.error('Audit Log error:', e.message); }
}

// ✅ دالة تسجيل الأخطاء (تُستدعى داخل catch blocks)
async function logError(err, req, errorType = 'general', extraInfo = null) {
  try {
    const errMsg = err?.message || String(err);
    const errStack = err?.stack || null;
    let bodyStr = null;
    if (req?.body) {
      try { bodyStr = redactBody(req.body).slice(0, 2000); } catch(e) {}
    }
    const extra = extraInfo ? JSON.stringify(extraInfo).slice(0, 1000) : null;
    await db.execute({
      sql: `INSERT INTO error_logs (error_type, endpoint, method, error_message, error_stack, user_username, request_body, ip_address)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        errorType,
        req?.path || null,
        req?.method || null,
        errMsg + (extra ? ' | ' + extra : ''),
        errStack,
        req?.user?.username || null,
        bodyStr,
        req?.ip || null
      ]
    });
  } catch (e) {
    console.error('❌ logError failed:', e.message);
  }
}

async function authMiddleware(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) return res.status(401).json({ error: 'يرجى تسجيل الدخول أولاً' });

    const result = await db.execute({
      sql: `SELECT s.user_id, s.expires_at, u.username, u.role, u.full_name
            FROM sessions s JOIN users u ON u.id = s.user_id
            WHERE s.token = ? AND u.is_active = 1`,
      args: [token]
    });

    if (result.rows.length === 0) return res.status(401).json({ error: 'الجلسة غير صالحة' });

    const session = result.rows[0];
    if (new Date(session.expires_at) < new Date()) {
      await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] });
      return res.status(401).json({ error: 'انتهت الجلسة' });
    }

    req.user = session;
    req.token = token;
    next();
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

function adminMiddleware(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'هذه العملية تتطلب صلاحيات الأدمن' });
  }
  next();
}

async function uploadBase64ToCloudinary(dataUri, folder = 'babyshop/products') {
  if (!dataUri || typeof dataUri !== 'string') return dataUri;
  if (!dataUri.startsWith('data:')) return dataUri;
  try {
    const result = await cloudinary.uploader.upload(dataUri, {
      folder,
      resource_type: 'auto',
    });
    return result.secure_url;
  } catch (err) {
    console.error('❌ Cloudinary upload failed:', err.message);
    throw new Error('تعذّر رفع الصورة — تحقق من الاتصال وحاول من جديد');
  }
}

function isVideoUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return url.startsWith('data:video/') || /\.(mp4|webm|ogg|mov|avi|mkv|m4v)(\?|$)/i.test(url);
}

function escapeTelegram(str) {
  return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function getTelegramChatIds() {
  const chatRes = await db.execute({
    sql: "SELECT value FROM settings WHERE key = 'telegramChatId'", args: []
  });
  const extraRes = await db.execute({
    sql: "SELECT value FROM settings WHERE key = 'telegramExtraChatIds'", args: []
  });
  const mainChatId = chatRes.rows[0]?.value || '';
  const extraRaw = extraRes.rows[0]?.value || '';

  const chatIds = [];
  const pushId = (id) => {
    const s = String(id || '').trim();
    if (s && !chatIds.includes(s)) chatIds.push(s);
  };

  if (mainChatId) pushId(mainChatId);
  if (extraRaw) {
    try {
      const parsed = JSON.parse(extraRaw);
      if (Array.isArray(parsed)) parsed.forEach(pushId);
      else extraRaw.split(',').forEach(pushId);
    } catch (e) {
      extraRaw.split(',').forEach(pushId);
    }
  }
  return chatIds;
}

async function sendTelegramMessage(text, options = {}) {
  try {
    const tokenRes = await db.execute({
      sql: "SELECT value FROM settings WHERE key = 'telegramBotToken'", args: []
    });
    const token = tokenRes.rows[0]?.value;

    if (!token) {
      console.log('⚠️ Telegram not configured (no token) — skipped');
      return false;
    }

    const chatIds = await getTelegramChatIds();
    if (chatIds.length === 0) {
      console.log('⚠️ Telegram: no chat IDs configured — skipped');
      return false;
    }

    const MAX_LEN = 4000;
    const chunks = [];
    if (text.length <= MAX_LEN) {
      chunks.push(text);
    } else {
      let remaining = text;
      while (remaining.length > 0) {
        let cut = Math.min(MAX_LEN, remaining.length);
        if (cut < remaining.length) {
          const lastNL = remaining.lastIndexOf('\n', cut);
          if (lastNL > MAX_LEN * 0.4) cut = lastNL;
        }
        chunks.push(remaining.slice(0, cut));
        remaining = remaining.slice(cut);
      }
    }
    console.log(`📤 Telegram: sending to ${chatIds.length} chat(s), ${chunks.length} chunk(s) each`);

    let successCount = 0, failCount = 0;
    for (const chatId of chatIds) {
      let chatOk = true;
      for (let i = 0; i < chunks.length; i++) {
        const chunk = chunks[i];
        const useHtml = options.parseMode !== false;
        const payload = { chat_id: chatId, text: chunk, disable_web_page_preview: true };
        if (useHtml) payload.parse_mode = 'HTML';

        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            signal: AbortSignal.timeout(6000),
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
          });
          const result = await res.json();

          if (!result.ok) {
            if (useHtml) {
              const plain = chunk.replace(/<[^>]*>/g, '');
              const retryRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
                method: 'POST',
                signal: AbortSignal.timeout(6000),
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ chat_id: chatId, text: plain, disable_web_page_preview: true })
              });
              const retryResult = await retryRes.json();
              if (!retryResult.ok) {
                chatOk = false;
                console.error(`❌ Telegram chat ${chatId} (chunk ${i+1}/${chunks.length}): ${retryResult.description}`);
              }
            } else {
              chatOk = false;
              console.error(`❌ Telegram chat ${chatId} (chunk ${i+1}/${chunks.length}): ${result.description}`);
            }
          }
        } catch (e) {
          chatOk = false;
          console.error(`❌ Telegram chat ${chatId} exception:`, e.message);
        }
      }
      if (chatOk) successCount++; else failCount++;
    }

    console.log(`📊 Telegram result: ${successCount} succeeded, ${failCount} failed`);
    return options.anyChat ? successCount > 0 : failCount === 0;
  } catch (e) {
    console.error('❌ Telegram exception:', e.message);
    return false;
  }
}

async function saveToTrash(itemType, itemId, itemName, itemData, user) {
  try {
    await db.execute({
      sql: `INSERT INTO deleted_items (item_type, item_id, item_name, item_data, deleted_by_user_id, deleted_by_username)
            VALUES (?, ?, ?, ?, ?, ?)`,
      args: [
        itemType, String(itemId), itemName || '', JSON.stringify(itemData),
        user?.user_id || null, user?.username || 'system'
      ]
    });
  } catch (e) { console.error('❌ saveToTrash error:', e.message); }
}

// ==================== النسخ الاحتياطي ====================
// النسخة تحمل صفوف الجداول كما هي، فيعود المتجر منها مطابقاً. المستخدمون يُحفظون للاطلاع فقط (بدون كلمات المرور)
const BACKUP_TABLES = ['products', 'product_colors', 'product_color_images', 'product_ages', 'product_details',
  'customers', 'orders', 'order_items', 'order_status_history', 'settings', 'theme_colors', 'delivery_prices'];
const BACKUP_USERS = 'SELECT id, username, email, full_name, role, is_active, created_at FROM users';
const SECRET_SETTINGS = ['telegramBotToken', 'ecotrackToken', 'adminCode'];
const AUTO_BACKUP = 1, SAFETY_BACKUP = 2; // قيمة is_auto: نسخة يومية، أو نسخة أُخذت قبل استعادة

async function readBackupData() {
  const results = await db.batch([...BACKUP_TABLES.map(t => `SELECT * FROM ${t}`), BACKUP_USERS], 'read');
  const tables = {};
  BACKUP_TABLES.forEach((t, i) => { tables[t] = results[i].rows.map(r => ({ ...r })); });
  tables.customers.forEach(c => { delete c.password_hash; });
  return { version: 3, createdAt: new Date().toISOString(), tables, users: results.at(-1).rows.map(r => ({ ...r })) };
}
const backupCounts = (data) => ({ products: data.tables.products.length, orders: data.tables.orders.length, users: (data.users || []).length });

async function createBackup(name, user, kind = 0) {
  const data = await readBackupData(), counts = backupCounts(data);
  const result = await db.execute({
    // الشرط داخل الإدراج: لا تُسجَّل نسختان يوميتان إذا طُلبتا في اللحظة نفسها
    sql: `INSERT INTO backups (name, description, data, item_counts, created_by_user_id, created_by_username, is_auto)
          SELECT ?, '', ?, ?, ?, ?, ? ${kind === AUTO_BACKUP ? `WHERE NOT EXISTS (${RECENT_BACKUP})` : ''}`,
    args: [
      name || `نسخة ${new Date().toISOString().slice(0, 10)}`, JSON.stringify(data), JSON.stringify(counts),
      user?.user_id || null, user?.username || 'system', kind
    ]
  });
  return { id: Number(result.lastInsertRowid), counts };
}

// كل يوم نسخة. 20 ساعة وليس 24 لأن موعد Vercel اليومي قد يتقدم أو يتأخر ساعة
const RECENT_BACKUP = `SELECT 1 FROM backups WHERE is_auto = ${AUTO_BACKUP} AND created_at > datetime('now', '-20 hours')`;
async function maybeAutoBackup() {
  try {
    if ((await db.execute(RECENT_BACKUP)).rows.length) return true;
    await createBackup('نسخة تلقائية', null, AUTO_BACKUP);
    const keep = (kind, count) => `DELETE FROM backups WHERE is_auto = ${kind} AND id NOT IN (SELECT id FROM backups WHERE is_auto = ${kind} ORDER BY id DESC LIMIT ${count})`;
    await runBatch([keep(AUTO_BACKUP, 14), keep(SAFETY_BACKUP, 5)]);
    return true;
  } catch (err) {
    console.error('Auto backup failed:', err.message);
    await logError(err, { path: '/api/cron/backup', method: 'GET' }, 'backup');
    return false;
  }
}

class BackupError extends Error {}
const sameTime = (a, b) => toIso(a) === toIso(b);
const sqlTime = (value) => String(value || new Date().toISOString()).slice(0, 19).replace('T', ' ');

// نسخ ما قبل ديسمبر 2026 (version 2) كانت تحفظ المنتجات بشكل صفحة العرض: نعيدها إلى صفوف الجداول
function upgradeBackup(old) {
  const t = Object.fromEntries(BACKUP_TABLES.map(name => [name, []]));
  let colorId = 0;
  for (const p of old.products || []) {
    t.products.push({
      id: p.id, name: p.name, slug: p.slug, category: p.category, category_label: p.categoryLabel, gender: p.gender,
      price: p.price, old_price: p.oldPrice, badge: p.badge, badge_type: p.badgeType, badge_color: p.badgeColor, badge_color_name: p.badgeColorName,
      description: p.description, stock_quantity: p.stockQuantity || 0, track_stock: p.stockQuantity == null ? 0 : 1, hidden_by_stock: p.hiddenByStock ? 1 : 0,
      is_active: p.isActive === false ? 0 : 1, is_set: p.isSet ? 1 : 0, views_count: p.viewsCount || 0, sales_count: p.salesCount || 0,
      created_at: sqlTime(p.createdAt), updated_at: sqlTime(p.updatedAt)
    });
    (p.colors || []).forEach((c, ci) => {
      const ages = c.comboAvailableAges?.length ? c.comboAvailableAges : c.soldAges?.length ? { soldOut: c.soldAges } : null;
      t.product_colors.push({
        id: ++colorId, product_id: p.id, name: c.name, hex: c.hex || '#cccccc', combo_name: c.comboName, part_label: c.partLabel,
        combo_available_ages: ages && JSON.stringify(ages), sort_order: ci
      });
      (c.images || []).filter(Boolean).forEach((url, i) => t.product_color_images.push({
        color_id: colorId, media_url: url, media_type: isVideoUrl(url) ? 'video' : 'image', is_main: i ? 0 : 1, pose: c.imagePoses?.[i] || null, sort_order: i
      }));
    });
    (p.ages || []).forEach((age, i) => t.product_ages.push({ product_id: p.id, age_label: age, sort_order: i }));
    (p.details || []).forEach((text, i) => t.product_details.push({ product_id: p.id, detail_text: text, sort_order: i }));
  }
  for (const { items, ...order } of old.orders || []) {
    t.orders.push(order);
    t.order_items.push(...(items || []));
  }
  t.settings = Object.entries(old.settings || {}).map(([key, value]) => ({ key, value }));
  t.theme_colors = Object.entries(old.theme || {}).map(([name, color_value]) => ({ name, color_value }));
  t.delivery_prices = (old.delivery || []).filter(d => d.delivery_type !== 'express');
  return { version: 3, createdAt: old.createdAt, tables: t, users: old.users || [] };
}
function readBackup(data) {
  if (data?.version === 2 && Array.isArray(data.products) && Array.isArray(data.delivery)) return upgradeBackup(data);
  const isRows = (rows) => Array.isArray(rows) && rows.every(r => r && typeof r === 'object');
  if (data?.version !== 3 || !data.tables || !BACKUP_TABLES.every(t => isRows(data.tables[t]))) throw new BackupError('هذا الملف ليس نسخة احتياطية صالحة لهذا المتجر');
  return data;
}

// الاستعادة لا تحذف شيئاً أُضيف بعد النسخة:
// - المنتجات: الناقص يعود، والموجود يرجع إلى بياناته في النسخة، ومخزونه الحالي يبقى لأن قطعاً بيعت بعدها
// - الطلبات: الناقص يعود، والموجود لا يتغير حتى لا تضيع حالته
// - ما حذفه الأدمن وما زال في سلة المحذوفات يبقى فيها
const RESTORE_PARTS = ['products', 'orders', 'settings', 'delivery'];
async function restoreBackup(rawData, parts, user, label) {
  const { tables: from } = readBackup(rawData);
  const wants = new Set(RESTORE_PARTS.filter(p => parts.includes(p)));
  if (!wants.size) throw new BackupError('اختر ما تريد استعادته');
  await createBackup(`قبل استعادة "${label}"`.slice(0, 200), user, SAFETY_BACKUP);

  const [products, colors, orders, customers, users, trash, settings, ...columnInfo] = (await db.batch([
    'SELECT id, name, slug, created_at FROM products', 'SELECT COALESCE(MAX(id), 0) AS top FROM product_colors',
    'SELECT id, order_number, client_ref FROM orders', 'SELECT id, phone FROM customers', 'SELECT id FROM users',
    'SELECT item_type, item_id FROM deleted_items', 'SELECT key, value FROM settings',
    ...BACKUP_TABLES.map(t => `PRAGMA table_info(${t})`)
  ], 'read')).map(r => r.rows);
  const columnsOf = Object.fromEntries(BACKUP_TABLES.map((t, i) => [t, columnInfo[i].map(c => c.name)]));
  const trashed = (type) => new Set(trash.filter(d => d.item_type === type).map(d => String(d.item_id)));
  const topId = (...lists) => lists.flat().reduce((top, r) => Math.max(top, Number(r.id) || 0), 0);
  const report = { newProducts: 0, updatedProducts: 0, newOrders: 0, inTrash: 0, settings: wants.has('settings'), delivery: wants.has('delivery') };
  const statements = [];
  // أسماء الأعمدة تؤخذ من قاعدة البيانات نفسها، فلا يصل أي نص من الملف إلى أمر SQL
  const insert = (table, rows, onConflict = '') => {
    const columns = columnsOf[table].filter(c => rows.some(r => r[c] !== undefined));
    for (let i = 0; i < rows.length; i += 400) {
      statements.push({
        sql: `INSERT INTO ${table} (${columns.join(', ')}) SELECT ${columns.map(c => `json_extract(value, '$.${c}')`).join(', ')} FROM json_each(?) WHERE true ${onConflict}`,
        args: [JSON.stringify(rows.slice(i, i + 400))]
      });
    }
  };
  const withoutId = ({ id, ...row }) => row;

  const productIds = new Map(); // رقم المنتج في النسخة ← رقمه في المتجر
  const findProduct = (p) => products.find(c => c.id === p.id && sameTime(c.created_at, p.created_at))
    || products.find(c => c.name === p.name && sameTime(c.created_at, p.created_at));
  for (const p of from.products) { const same = findProduct(p); if (same) productIds.set(p.id, same.id); }

  if (wants.has('products')) {
    const inTrash = trashed('product'), usedIds = new Set(products.map(p => p.id)), slugs = new Set(products.map(p => p.slug));
    let nextId = topId(products, from.products) + 1;
    const rows = [];
    for (const p of from.products) {
      if (productIds.has(p.id)) { rows.push({ ...p, id: productIds.get(p.id), slug: products.find(c => c.id === productIds.get(p.id)).slug }); report.updatedProducts++; continue; }
      if (inTrash.has(String(p.id))) { report.inTrash++; continue; }
      const id = usedIds.has(p.id) ? nextId++ : p.id;
      const slug = p.slug && slugs.has(p.slug) ? `${p.slug}-${id}` : p.slug;
      slugs.add(slug);
      productIds.set(p.id, id);
      rows.push({ ...p, id, slug });
      report.newProducts++;
    }
    const kept = new Set(['id', 'slug', 'stock_quantity', 'track_stock', 'hidden_by_stock', 'views_count', 'sales_count', 'created_at', 'updated_at', 'is_active']);
    insert('products', rows, `ON CONFLICT(id) DO UPDATE SET ${columnsOf.products.filter(c => !kept.has(c)).map(c => `${c} = excluded.${c}`).join(', ')},
      is_active = CASE WHEN products.hidden_by_stock = 1 OR excluded.hidden_by_stock = 1 THEN products.is_active ELSE excluded.is_active END, updated_at = datetime('now')`);
    const restored = new Set(rows.map(r => r.id)), ids = JSON.stringify([...restored]), inIds = 'IN (SELECT value FROM json_each(?))';
    statements.push(
      { sql: `DELETE FROM product_color_images WHERE color_id IN (SELECT id FROM product_colors WHERE product_id ${inIds})`, args: [ids] },
      ...['product_colors', 'product_ages', 'product_details'].map(t => ({ sql: `DELETE FROM ${t} WHERE product_id ${inIds}`, args: [ids] }))
    );
    const ofRestored = (table) => from[table].filter(r => restored.has(productIds.get(r.product_id))).map(r => ({ ...r, product_id: productIds.get(r.product_id) }));
    let nextColor = Math.max(Number(colors[0].top), topId(from.product_colors)) + 1;
    const colorIds = new Map();
    insert('product_colors', ofRestored('product_colors').map(c => { colorIds.set(c.id, nextColor); return { ...c, id: nextColor++ }; }));
    insert('product_color_images', from.product_color_images.filter(i => colorIds.has(i.color_id)).map(i => ({ ...withoutId(i), color_id: colorIds.get(i.color_id) })));
    for (const t of ['product_ages', 'product_details']) insert(t, ofRestored(t).map(withoutId));
  }

  if (wants.has('orders')) {
    const inTrash = trashed('order'), numbers = new Set(orders.map(o => o.order_number)), usedIds = new Set(orders.map(o => o.id));
    const refs = new Set(orders.map(o => o.client_ref).filter(Boolean)), existingProducts = new Set(products.map(p => p.id));
    const customerPhones = new Map(from.customers.map(c => [c.id, c.phone])), knownPhones = new Set(customers.map(c => c.phone));
    const orderIds = new Map(), userIds = new Set(users.map(u => u.id));
    let nextId = topId(orders, from.orders) + 1, nextCustomer = topId(customers, from.customers) + 1;
    const customerIds = new Map(customers.map(c => [c.phone, c.id])), usedCustomers = new Set(customers.map(c => c.id));
    insert('customers', from.customers.filter(c => !knownPhones.has(c.phone)).map(c => {
      const id = usedCustomers.has(c.id) ? nextCustomer++ : c.id;
      customerIds.set(c.phone, id);
      return { ...c, id };
    }));
    // طلب موجود ضاع سجل زبونه: يُربط به من جديد
    statements.push('UPDATE orders SET customer_id = (SELECT id FROM customers WHERE phone = orders.phone1) WHERE customer_id IS NULL OR customer_id NOT IN (SELECT id FROM customers)');
    const missing = from.orders.filter(o => {
      if (numbers.has(o.order_number) || (o.client_ref && refs.has(o.client_ref))) return false;
      if (inTrash.has(String(o.order_number))) { report.inTrash++; return false; }
      return true;
    });
    insert('orders', missing.map(o => {
      const id = usedIds.has(o.id) ? nextId++ : o.id;
      orderIds.set(o.id, id);
      return { ...o, id, shipping_notified: o.shipping_status, customer_id: customerIds.get(customerPhones.get(o.customer_id) || o.phone1) ?? null };
    }));
    insert('order_items', from.order_items.filter(i => orderIds.has(i.order_id)).map(i => {
      const productId = productIds.get(i.product_id) ?? null;
      // مخزون المنتج الموجود لم يُخصم منه هذا الطلب العائد، فلا يُضاف إليه إذا أُلغي
      return { ...withoutId(i), order_id: orderIds.get(i.order_id), product_id: productId, stock_deducted: productId && !existingProducts.has(productId) ? i.stock_deducted : 0 };
    }));
    insert('order_status_history', from.order_status_history.filter(h => orderIds.has(h.order_id)).map(h => ({
      ...withoutId(h), order_id: orderIds.get(h.order_id), changed_by_user_id: userIds.has(h.changed_by_user_id) ? h.changed_by_user_id : null
    })));
    report.newOrders = missing.length;
  }

  if (wants.has('settings')) {
    // مفاتيح تيليجرام وEcotrack: المفتاح الحالي هو الصحيح غالباً، فلا نستبدله بمفتاح قديم
    const current = new Map(settings.map(s => [s.key, s.value]));
    insert('settings', from.settings.filter(s => !SECRET_SETTINGS.includes(s.key) || (s.value && !current.get(s.key))).map(({ key, value }) => ({ key, value: String(value ?? '') })),
      "ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')");
    insert('theme_colors', from.theme_colors.map(({ name, color_value }) => ({ name, color_value })),
      "ON CONFLICT(name) DO UPDATE SET color_value = excluded.color_value, updated_at = datetime('now')");
  }
  if (wants.has('delivery')) {
    insert('delivery_prices', from.delivery_prices.map(({ delivery_type, wilaya, price }) => ({ delivery_type, wilaya, price })),
      "ON CONFLICT(delivery_type, wilaya) DO UPDATE SET price = excluded.price, updated_at = datetime('now')");
  }
  await runBatch(statements); // كلها معاً أو لا شيء
  await logAction(user?.username, 'استعادة نسخة احتياطية', `${label}: ${JSON.stringify(report)}`);
  return report;
}

// ============================================================
// 4) Health
// ============================================================
app.get('/api/health', async (req, res) => {
  try { await db.execute('SELECT 1'); res.json({ status: 'ok', time: new Date().toISOString() }); }
  catch (err) { res.status(500).json({ status: 'error', message: err.message }); }
});

// ============================================================
// 5) AUTH
// ============================================================
const MIN_PASSWORD = 8;

// حماية من تخمين كلمة المرور: 8 محاولات خاطئة لكل مستخدم من نفس الجهاز ثم انتظار 15 دقيقة
const loginFailures = new Map();
const LOGIN_WINDOW = 15 * 60 * 1000;
function loginBlocked(key) {
  const f = loginFailures.get(key);
  if (!f) return false;
  if (Date.now() - f.since > LOGIN_WINDOW) { loginFailures.delete(key); return false; }
  return f.count >= 8;
}
function noteLoginFailure(key) {
  if (loginFailures.size > 5000) loginFailures.clear();
  const f = loginFailures.get(key);
  if (f) f.count++; else loginFailures.set(key, { count: 1, since: Date.now() });
}

app.get('/api/auth/setup-status', async (req, res) => {
  try {
    const count = await db.execute('SELECT COUNT(*) as c FROM users');
    res.json({ needed: Number(count.rows[0].c) === 0, code: !!(await readAdminCode()) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// كود يُطلب قبل صفحة تسجيل الدخول، يغيّره الأدمن من الإعدادات. الحماية الأساسية تبقى اسم المستخدم وكلمة المرور
async function readAdminCode() {
  const row = (await db.execute("SELECT value FROM settings WHERE key = 'adminCode'")).rows[0];
  return row ? cleanCode(row.value) : '0000'; // لم يُغيَّر بعد. الفارغ = بدون كود
}
// ٠٠٠٠ من لوحة مفاتيح عربية هي نفسها 0000
const cleanCode = (v) => String(v ?? '').normalize('NFC').replace(/[٠-٩]/g, d => d.charCodeAt(0) - 0x660).trim();
app.post('/api/auth/code', async (req, res) => {
  try {
    const attemptKey = `${req.ip}|#code`;
    if (loginBlocked(attemptKey)) return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة ثم حاول من جديد' });
    const code = await readAdminCode();
    if (code && cleanCode(req.body?.code) !== code) { noteLoginFailure(attemptKey); return res.status(401).json({ error: 'الكود غير صحيح' }); }
    loginFailures.delete(attemptKey);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/setup', async (req, res) => {
  try {
    const count = await db.execute('SELECT COUNT(*) as c FROM users');
    if (Number(count.rows[0].c) > 0) return res.status(400).json({ error: 'تم إنشاء حساب الأدمن من قبل' });
    const { username = 'admin', password, email, full_name } = req.body;
    if (!password || String(password).length < MIN_PASSWORD) return res.status(400).json({ error: `كلمة المرور قصيرة (${MIN_PASSWORD} أحرف على الأقل)` });
    const hash = await bcrypt.hash(password, 10);
    await db.execute({
      sql: `INSERT INTO users (username, email, password_hash, full_name, role) VALUES (?, ?, ?, ?, 'admin')`,
      args: [username, email || null, hash, full_name || 'مدير المتجر']
    });
    res.json({ success: true, message: 'Admin account created' });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'أدخل اسم المستخدم وكلمة المرور' });
    const attemptKey = `${req.ip}|${username}`;
    if (loginBlocked(attemptKey)) return res.status(429).json({ error: 'محاولات كثيرة خاطئة — انتظر 15 دقيقة ثم حاول من جديد' });
    const refuse = () => { noteLoginFailure(attemptKey); return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' }); };
    const result = await db.execute({ sql: 'SELECT * FROM users WHERE username = ? AND is_active = 1', args: [username] });
    if (result.rows.length === 0) return refuse();
    const user = result.rows[0];
    const ok = await bcrypt.compare(String(password), user.password_hash);
    if (!ok) return refuse();
    loginFailures.delete(attemptKey);
    const token = generateToken();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    await db.execute({
      sql: `INSERT INTO sessions (user_id, token, ip_address, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)`,
      args: [user.id, token, req.ip || '', req.headers['user-agent'] || '', expiresAt]
    });
    await db.execute({ sql: `UPDATE users SET last_login_at = datetime('now') WHERE id = ?`, args: [user.id] });
    await logAction(user.username, 'تسجيل دخول', 'تم تسجيل الدخول إلى لوحة التحكم');
    res.json({
      success: true, token, expiresAt,
      user: { id: user.id, username: user.username, role: user.role, full_name: user.full_name, email: user.email }
    });
  } catch (err) {
    await logError(err, req, 'login');
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/auth/logout', authMiddleware, async (req, res) => {
  try { await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [req.token] }); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/auth/me', authMiddleware, (req, res) => res.json({ user: req.user }));

// ============================================================
// 5.b) USERS MANAGEMENT & LOGS
// ============================================================
app.get('/api/users', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const result = await db.execute({
      sql: 'SELECT id, username, email, full_name, role, is_active, last_login_at, created_at FROM users ORDER BY created_at ASC', args: []
    });
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/logs', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const result = await db.execute('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 200');
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/users/:id/activity', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const userRes = await db.execute({ sql: 'SELECT username FROM users WHERE id = ?', args: [id] });
    if (userRes.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    const username = userRes.rows[0].username;
    const logs = await db.execute({
      sql: 'SELECT * FROM audit_logs WHERE username = ? ORDER BY created_at DESC LIMIT 100',
      args: [username]
    });
    res.json(logs.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/users', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { username, password, role, full_name, email } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'اسم المستخدم وكلمة المرور مطلوبان' });
    if (String(password).length < MIN_PASSWORD) return res.status(400).json({ error: `كلمة المرور قصيرة (${MIN_PASSWORD} أحرف على الأقل)` });
    if (!['admin', 'staff'].includes(role)) return res.status(400).json({ error: 'دور غير صالح' });
    const existing = await db.execute({ sql: 'SELECT id FROM users WHERE username = ?', args: [username] });
    if (existing.rows.length > 0) return res.status(400).json({ error: 'اسم المستخدم موجود مسبقاً' });
    const hash = await bcrypt.hash(password, 10);
    const result = await db.execute({
      sql: `INSERT INTO users (username, email, password_hash, full_name, role) VALUES (?, ?, ?, ?, ?)`,
      args: [username, email || null, hash, full_name || null, role]
    });
    await logAction(req.user.username, 'إضافة مستخدم', `تم إضافة المستخدم ${username} بدور ${role}`);
    res.json({ success: true, id: Number(result.lastInsertRowid) });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/users/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (id === req.user.user_id) {
      if (req.body.is_active === false) return res.status(400).json({ error: 'لا يمكنك تعطيل حسابك الخاص' });
      const { role } = req.body;
      if (role && role !== 'admin') return res.status(400).json({ error: 'لا يمكنك تخفيض صلاحياتك الخاصة' });
    }
    const { role, full_name, email, is_active, password } = req.body;
    const updates = []; const args = [];
    if (role && ['admin','staff'].includes(role)) { updates.push('role = ?'); args.push(role); }
    if (full_name !== undefined) { updates.push('full_name = ?'); args.push(full_name || null); }
    if (email !== undefined) { updates.push('email = ?'); args.push(email || null); }
    if (is_active !== undefined) { updates.push('is_active = ?'); args.push(is_active ? 1 : 0); }
    if (password) {
      if (String(password).length < MIN_PASSWORD) return res.status(400).json({ error: `كلمة المرور قصيرة (${MIN_PASSWORD} أحرف على الأقل)` });
      const hash = await bcrypt.hash(password, 10);
      updates.push('password_hash = ?'); args.push(hash);
    }
    if (updates.length === 0) return res.status(400).json({ error: 'لا توجد تغييرات' });
    updates.push("updated_at = datetime('now')");
    args.push(id);
    await db.execute({ sql: `UPDATE users SET ${updates.join(', ')} WHERE id = ?`, args });
    // تغيير كلمة المرور أو تعطيل الحساب يُخرج المستخدم من كل أجهزته (ما عدا جلستي الحالية)
    if (password || is_active === false) {
      await db.execute({ sql: 'DELETE FROM sessions WHERE user_id = ? AND token <> ?', args: [id, req.token] });
    }
    await logAction(req.user.username, 'تعديل مستخدم', `تم تعديل المستخدم رقم ${id}`);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/users/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    if (id === req.user.user_id) return res.status(400).json({ error: 'لا يمكنك حذف حسابك الخاص' });
    const u = await db.execute({ sql: 'SELECT * FROM users WHERE id = ?', args: [id] });
    if (u.rows.length > 0) {
      const uData = u.rows[0];
      await saveToTrash('user', id, uData.username, uData, req.user);
      await logAction(req.user.username, 'حذف مستخدم', `تم حذف المستخدم ${uData.username}`);
    }
    await runBatch([
      { sql: 'DELETE FROM sessions WHERE user_id = ?', args: [id] },
      { sql: 'DELETE FROM users WHERE id = ?', args: [id] }
    ]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/telegram/test', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const tokenRes = await db.execute({ sql: "SELECT value FROM settings WHERE key = 'telegramBotToken'", args: [] });
    const token = tokenRes.rows[0]?.value;
    if (!token) return res.status(400).json({ error: 'لم يتم تكوين Bot Token بعد' });

    const chatIds = await getTelegramChatIds();
    if (chatIds.length === 0) {
      return res.status(400).json({ error: 'لا توجد أي معرفات دردشة (Chat IDs) — أضف معرفاً أساسياً على الأقل' });
    }

    const ok = await sendTelegramMessage(req.body?.kind === 'delivered'
      // نفس الرسالة التي تصل عند التسليم الحقيقي، بطلب وهمي لا يُسجَّل في المتجر
      ? '🧪 <b>تجربة: هكذا ستصلك رسالة التسليم (الطلب غير حقيقي)</b>\n\n' + parcelNews({
        id: 0, first_name: 'زبون', last_name: 'تجريبي', phone1: '0550000000', wilaya: 'الجزائر', municipality: 'باب الزوار',
        tracking_number: 'TEST-0000', subtotal: 7200, shipping_status: 'delivered'
      })
      : '🧪 <b>رسالة تجريبية</b>\n\nإذا وصلتك هذه الرسالة، فإن إعدادات البوت تعمل بنجاح ✓'
    );

    if (!ok) {
      return res.status(400).json({
        error: `تمت المحاولة على ${chatIds.length} دردشة، لكن فشل الإرسال لبعضها. تأكد أن كل معرف أرسل /start للبوت.`
      });
    }
    res.json({ success: true, chatCount: chatIds.length });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 5.b) STOCK — المخزون
// track_stock = 0  → المنتج بلا عدد محدد (لا يختفي تلقائياً)
// hidden_by_stock = 1 → أُخفي تلقائياً بسبب النفاد، فيعود تلقائياً عند توفر الكمية
// ============================================================
class StockError extends Error {
  constructor(message, productId, code = 'OUT_OF_STOCK') { super(message); this.productId = productId; this.code = code; }
}

// null / '' = بدون عدد محدد ، undefined = لم يتغير
function parseStockInput(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new StockError('عدد القطع يجب أن يكون رقماً صحيحاً (0 أو أكثر)');
  return n;
}

async function syncStockVisibility(productId) {
  await db.execute({
    sql: `UPDATE products SET is_active = 0, hidden_by_stock = 1
          WHERE id = ? AND is_active = 1 AND track_stock = 1 AND stock_quantity <= 0`,
    args: [productId]
  });
  await db.execute({
    sql: `UPDATE products SET is_active = 1, hidden_by_stock = 0
          WHERE id = ? AND hidden_by_stock = 1 AND (track_stock = 0 OR stock_quantity > 0)`,
    args: [productId]
  });
}

async function setProductStock(productId, stock) {
  await db.execute({
    sql: `UPDATE products SET track_stock = ?, stock_quantity = ?, updated_at = datetime('now') WHERE id = ?`,
    args: [stock === null ? 0 : 1, stock === null ? 0 : stock, productId]
  });
}

async function returnStock(productId, qty) {
  await db.execute({
    sql: 'UPDATE products SET stock_quantity = stock_quantity + ? WHERE id = ? AND track_stock = 1',
    args: [qty, productId]
  });
  await syncStockVisibility(productId);
}

// يخصم كل الكميات أو لا يخصم شيئاً. الشرط داخل UPDATE نفسه حتى لا يُباع آخر منتج مرتين.
// items: [{ productId, qty }] — يعيد Map بالمنتجات التي خُصم منها فعلاً
async function reserveStock(items, { onlyVisible = false } = {}) {
  const wanted = new Map();
  for (const it of items) wanted.set(it.productId, (wanted.get(it.productId) || 0) + it.qty);

  const reserved = new Map();
  try {
    for (const [productId, qty] of wanted) {
      const pRes = await db.execute({ sql: 'SELECT name, is_active, track_stock FROM products WHERE id = ?', args: [productId] });
      const p = pRes.rows[0];
      if (!p || (onlyVisible && !Number(p.is_active))) {
        throw new StockError(`عذراً، المنتج "${p ? p.name : ''}" نفد ولم يعد متوفراً`, productId);
      }
      if (!Number(p.track_stock)) continue;
      const upd = await db.execute({
        sql: 'UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ? AND track_stock = 1 AND stock_quantity >= ?',
        args: [qty, productId, qty]
      });
      if (!upd.rowsAffected) {
        throw new StockError(`عذراً، الكمية المطلوبة من "${p.name}" غير متوفرة حالياً`, productId);
      }
      reserved.set(productId, qty);
      await syncStockVisibility(productId);
    }
  } catch (err) {
    for (const [productId, qty] of reserved) await returnStock(productId, qty);
    throw err;
  }
  return reserved;
}

// إرجاع قطع الطلب إلى المخزون (عند الإلغاء أو الحذف) — كل سطر يُرجع مرة واحدة فقط
async function releaseOrderStock(orderId) {
  const items = await db.execute({
    sql: 'SELECT id, product_id, stock_deducted FROM order_items WHERE order_id = ? AND stock_deducted > 0', args: [orderId]
  });
  for (const it of items.rows) {
    const upd = await db.execute({ sql: 'UPDATE order_items SET stock_deducted = 0 WHERE id = ? AND stock_deducted > 0', args: [it.id] });
    if (upd.rowsAffected && it.product_id) await returnStock(it.product_id, Number(it.stock_deducted));
  }
}

// خصم قطع طلب كان ملغى ثم أُعيد تفعيله
async function deductOrderStock(orderId) {
  const items = await db.execute({
    sql: `SELECT oi.id, oi.product_id, oi.quantity FROM order_items oi JOIN products p ON p.id = oi.product_id
          WHERE oi.order_id = ? AND oi.stock_deducted = 0`, args: [orderId]
  });
  const reserved = await reserveStock(items.rows.map(r => ({ productId: r.product_id, qty: Number(r.quantity) })));
  for (const it of items.rows) {
    if (reserved.has(it.product_id)) {
      await db.execute({ sql: 'UPDATE order_items SET stock_deducted = quantity WHERE id = ?', args: [it.id] });
    }
  }
}

// دور صاحب الجلسة ('admin' / 'staff') أو null للزائر — للمسارات العامة التي يختلف ردها حسب المستخدم
async function getSessionRole(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  const s = await db.execute({
    sql: 'SELECT s.expires_at, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND u.is_active = 1', args: [header.slice(7)]
  });
  if (s.rows.length === 0 || new Date(s.rows[0].expires_at) < new Date()) return null;
  return s.rows[0].role;
}
async function isLoggedIn(req) { return (await getSessionRole(req)) !== null; }

// الزبون لا يرى أي شيء عن المخزون أو المبيعات
function toPublicProduct(product) {
  const { stockQuantity, hiddenByStock, salesCount, viewsCount, ...rest } = product;
  return rest;
}

// ============================================================
// 6) PRODUCTS
// ============================================================
function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    if (!map.has(row[key])) map.set(row[key], []);
    map.get(row[key]).push(row);
  }
  return map;
}

// كل المنتجات المطلوبة مع ألوانها وصورها وأعمارها في رحلة واحدة إلى قاعدة البيانات
async function loadProducts(where, args = [], orderBy = 'created_at DESC, id DESC') {
  const ids = `SELECT id FROM products WHERE ${where}`;
  const [products, colors, images, ages, details] = await db.batch([
    { sql: `SELECT * FROM products WHERE ${where} ORDER BY ${orderBy}`, args },
    { sql: `SELECT * FROM product_colors WHERE product_id IN (${ids}) ORDER BY sort_order, id`, args },
    { sql: `SELECT * FROM product_color_images WHERE color_id IN (SELECT id FROM product_colors WHERE product_id IN (${ids})) ORDER BY is_main DESC, sort_order, id`, args },
    { sql: `SELECT * FROM product_ages WHERE product_id IN (${ids}) ORDER BY sort_order, id`, args },
    { sql: `SELECT * FROM product_details WHERE product_id IN (${ids}) ORDER BY sort_order, id`, args }
  ], 'read');
  const colorsOf = groupBy(colors.rows, 'product_id');
  const imagesOf = groupBy(images.rows, 'color_id');
  const agesOf = groupBy(ages.rows, 'product_id');
  const detailsOf = groupBy(details.rows, 'product_id');
  return products.rows.map(p => buildProduct(p, colorsOf.get(p.id) || [], imagesOf, agesOf.get(p.id) || [], detailsOf.get(p.id) || []));
}

async function getProductWithRelations(id) {
  return (await loadProducts('id = ?', [id]))[0] || null;
}

function buildProduct(product, colorRows, imagesOf, ageRows, detailRows) {
  const flatColors = colorRows.map(c => {
    const imgs = imagesOf.get(c.id) || [];
    const images = imgs.map(r => r.media_url);
    // الطقم: قائمة أعماره المتوفرة ["سنتان"]. اللون العادي: { soldOut: [...] } أي الأعمار التي انتهت منه
    let comboAvailableAges = [], soldAges = [];
    if (c.combo_available_ages) {
      try {
        const saved = JSON.parse(c.combo_available_ages);
        if (Array.isArray(saved)) comboAvailableAges = saved;
        else if (Array.isArray(saved?.soldOut)) soldAges = saved.soldOut;
      } catch (e) { /* قيمة تالفة: كل الأعمار متوفرة */ }
    }
    return {
      id: c.id, name: c.name, hex: c.hex,
      comboName: c.combo_name || null, partLabel: c.part_label || null,
      comboAvailableAges, soldAges,
      image: images[0] || '',
      images: images.length ? images : [''],
      imagePoses: imgs.map(r => r.pose || '')
    };
  });

  const isSet = !!Number(product.is_set);
  let combos = null;
  if (isSet) {
    const comboMap = new Map();
    flatColors.forEach(c => {
      const key = c.comboName || 'المجموعة الأساسية';
      if (!comboMap.has(key)) {
        comboMap.set(key, {
          name: key, images: c.images, imagePoses: c.imagePoses, parts: [],
          availableAges: Array.isArray(c.comboAvailableAges) ? [...c.comboAvailableAges] : []
        });
      }
      comboMap.get(key).parts.push({ label: c.partLabel || 'قطعة', name: c.name, hex: c.hex });
    });
    combos = Array.from(comboMap.values());
  }

  return {
    id: product.id, name: product.name, slug: product.slug,
    category: product.category, categoryLabel: product.category_label,
    gender: product.gender, price: product.price, oldPrice: product.old_price,
    badge: product.badge, badgeType: product.badge_type,
    badgeColor: product.badge_color || '#feca57',
    badgeColorName: product.badge_color_name || 'أصفر فاتح',
    description: product.description,
    stockQuantity: Number(product.track_stock) ? Number(product.stock_quantity) : null,
    hiddenByStock: !!Number(product.hidden_by_stock),
    isActive: !!Number(product.is_active), hidden: !Number(product.is_active),
    isSet, combos, viewsCount: product.views_count, salesCount: product.sales_count,
    colors: flatColors,
    ages: ageRows.map(a => a.age_label),
    details: detailRows.map(d => d.detail_text),
    createdAt: toIso(product.created_at), updatedAt: toIso(product.updated_at)
  };
}

app.get('/api/products', async (req, res) => {
  try {
    const { category, gender, search, include_hidden } = req.query;
    const staff = await isLoggedIn(req);
    let sql = '1=1';
    const args = [];
    if (!staff || include_hidden !== '1') sql += ' AND is_active = 1';
    if (category && category !== 'all') { sql += ' AND category = ?'; args.push(category); }
    if (gender && gender !== 'all') { sql += " AND (gender = ? OR gender = 'both')"; args.push(gender); }
    if (search) { sql += ' AND (name LIKE ? OR category_label LIKE ?)'; args.push(`%${search}%`, `%${search}%`); }
    const products = await loadProducts(sql, args);
    res.json(staff ? products : products.map(toPublicProduct));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/products/:id', async (req, res) => {
  try {
    const product = await getProductWithRelations(parseInt(req.params.id));
    const staff = await isLoggedIn(req);
    if (!product || (product.hidden && !staff)) return res.status(404).json({ error: 'المنتج غير موجود' });
    await db.execute({ sql: 'UPDATE products SET views_count = views_count + 1 WHERE id = ?', args: [product.id] });
    res.json(staff ? product : toPublicProduct(product));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// يستبدل ألوان المنتج وصوره وأعماره وتفاصيله دفعة واحدة: إما يُحفظ كل شيء أو لا يتغير شيء
async function saveProductRelations(productId, colors, ages, details) {
  const statements = deleteProductRelations(productId);

  let ci = 0;
  for (const c of (Array.isArray(colors) ? colors : [])) {
    if (!c || !c.name) continue;
    const soldAges = !c.comboName && Array.isArray(c.soldAges) ? c.soldAges.map(a => String(a).trim()).filter(Boolean) : [];
    const comboAgesJson = Array.isArray(c.comboAvailableAges) && c.comboAvailableAges.length ? JSON.stringify(c.comboAvailableAges)
      : soldAges.length ? JSON.stringify({ soldOut: soldAges }) : null;
    statements.push({
      sql: 'INSERT INTO product_colors (product_id, name, hex, combo_name, part_label, combo_available_ages, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [productId, c.name, c.hex || '#cccccc', c.comboName || null, c.partLabel || null, comboAgesJson, ci]
    });
    let imgs = [];
    const poses = Array.isArray(c.imagePoses) ? c.imagePoses : [];
    if (Array.isArray(c.images) && c.images.length) imgs = c.images.map((url, i) => ({ url, pose: poses[i] || null })).filter(m => m.url);
    else if (c.image) imgs = [{ url: c.image, pose: null }];
    for (let ii = 0; ii < imgs.length; ii++) {
      const finalUrl = await uploadBase64ToCloudinary(imgs[ii].url, `babyshop/products/${productId}`);
      statements.push({
        sql: `INSERT INTO product_color_images (color_id, media_url, media_type, is_main, sort_order, pose)
              VALUES ((SELECT id FROM product_colors WHERE product_id = ? AND sort_order = ?), ?, ?, ?, ?, ?)`,
        args: [productId, ci, finalUrl, isVideoUrl(finalUrl) ? 'video' : 'image', ii === 0 ? 1 : 0, ii, imgs[ii].pose]
      });
    }
    ci++;
  }

  (Array.isArray(ages) ? ages : []).forEach((age, i) => {
    const label = typeof age === 'string' ? age.trim() : (age?.label || '');
    if (label) statements.push({ sql: 'INSERT INTO product_ages (product_id, age_label, sort_order) VALUES (?, ?, ?)', args: [productId, label, i] });
  });
  (Array.isArray(details) ? details : []).forEach((detail, i) => {
    if (detail) statements.push({ sql: 'INSERT INTO product_details (product_id, detail_text, sort_order) VALUES (?, ?, ?)', args: [productId, String(detail), i] });
  });
  await runBatch(statements);
}

function deleteProductRelations(productId) {
  return [
    { sql: 'DELETE FROM product_color_images WHERE color_id IN (SELECT id FROM product_colors WHERE product_id = ?)', args: [productId] },
    { sql: 'DELETE FROM product_colors WHERE product_id = ?', args: [productId] },
    { sql: 'DELETE FROM product_ages WHERE product_id = ?', args: [productId] },
    { sql: 'DELETE FROM product_details WHERE product_id = ?', args: [productId] }
  ];
}

app.post('/api/products', authMiddleware, async (req, res) => {
  try {
    const {
      name, category, categoryLabel, gender, price, oldPrice,
      badge, badgeType, badgeColor, badgeColorName, description,
      colors, ages, details, stockQuantity, isSet, hidden
    } = req.body;
    if (!name || price === undefined) return res.status(400).json({ error: 'اسم المنتج والسعر مطلوبان' });
    if (!(Number(price) > 0)) return res.status(400).json({ error: 'السعر يجب أن يكون أكبر من 0' });
    const stock = parseStockInput(stockQuantity) ?? null;
    const slug = (name.toLowerCase().replace(/\s+/g, '-').replace(/[^\w\u0600-\u06FF-]/g, '') || 'product') + '-' + Date.now();
    const effectiveActive = hidden ? 0 : 1;

    const result = await db.execute({
      sql: `INSERT INTO products
        (name, slug, category, category_label, gender, price, old_price, badge, badge_type, badge_color, badge_color_name, description, stock_quantity, is_active, is_set)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        name, slug, category || 'winter', categoryLabel || category || 'شتوي',
        gender || 'both', Number(price), oldPrice ? Number(oldPrice) : null,
        badge || null, badgeType || 'new', badgeColor || '#feca57',
        badgeColorName || 'أصفر فاتح', description || '',
        stock ?? 0, effectiveActive, isSet ? 1 : 0
      ]
    });
    const id = Number(result.lastInsertRowid);
    await setProductStock(id, stock);
    await saveProductRelations(id, colors, ages, details);
    await syncStockVisibility(id);
    await logAction(req.user.username, 'إضافة منتج', `تم إضافة المنتج ${name}`);
    const product = await getProductWithRelations(id);
    res.json({ success: true, id, product });
  } catch (err) {
    if (err instanceof StockError) return res.status(400).json({ error: err.message });
    console.error('POST /products:', err);
    await logError(err, req, 'product-save');
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/products/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const {
      name, category, categoryLabel, gender, price, oldPrice,
      badge, badgeType, badgeColor, badgeColorName, description,
      colors, ages, details, stockQuantity, isActive, isSet, hidden
    } = req.body;

    const current = await db.execute({ sql: 'SELECT is_active FROM products WHERE id = ?', args: [id] });
    if (current.rows.length === 0) return res.status(404).json({ error: 'المنتج غير موجود' });
    if (!name || !(Number(price) > 0)) return res.status(400).json({ error: 'اسم المنتج والسعر مطلوبان' });

    const stock = parseStockInput(stockQuantity);
    let effectiveActive;
    if (hidden !== undefined) effectiveActive = hidden ? 0 : 1;
    else if (isActive !== undefined) effectiveActive = isActive ? 1 : 0;
    else effectiveActive = Number(current.rows[0].is_active);

    await db.execute({
      sql: `UPDATE products SET
        name=?, category=?, category_label=?, gender=?, price=?, old_price=?,
        badge=?, badge_type=?, badge_color=?, badge_color_name=?, description=?, is_active=?, is_set=?,
        updated_at=datetime('now') WHERE id=?`,
      args: [
        name, category, categoryLabel, gender, Number(price),
        oldPrice ? Number(oldPrice) : null, badge || null, badgeType || 'new',
        badgeColor || '#feca57', badgeColorName || 'أصفر فاتح',
        description || '', effectiveActive, isSet ? 1 : 0, id
      ]
    });
    if (hidden !== undefined || isActive !== undefined) {
      await db.execute({ sql: 'UPDATE products SET hidden_by_stock = 0 WHERE id = ?', args: [id] });
    }
    if (stock !== undefined) await setProductStock(id, stock);
    await syncStockVisibility(id);

    await saveProductRelations(id, colors, ages, details);
    await logAction(req.user.username, 'تعديل منتج', `تم تعديل المنتج ${name}`);
    const product = await getProductWithRelations(id);
    res.json({ success: true, product });
  } catch (err) {
    if (err instanceof StockError) return res.status(400).json({ error: err.message });
    await logError(err, req, 'product-save');
    res.status(500).json({ error: err.message });
  }
});

// ✅ تعديل سريع من جدول المنتجات: العدد و/أو سويتش الإخفاء فقط (دون لمس الألوان والصور)
app.patch('/api/products/:id/stock', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { hidden } = req.body;
    const stock = parseStockInput(req.body.stockQuantity);
    const current = await db.execute({ sql: 'SELECT name, track_stock, stock_quantity FROM products WHERE id = ?', args: [id] });
    if (current.rows.length === 0) return res.status(404).json({ error: 'المنتج غير موجود' });
    const p = current.rows[0];

    if (stock !== undefined) await setProductStock(id, stock);
    if (hidden !== undefined) {
      const left = stock !== undefined ? stock : (Number(p.track_stock) ? Number(p.stock_quantity) : null);
      if (!hidden && left !== null && left <= 0) {
        return res.status(409).json({ error: 'المخزون 0 — اكتب عدد القطع الجديد أولاً ليظهر المنتج' });
      }
      await db.execute({ sql: 'UPDATE products SET is_active = ?, hidden_by_stock = 0 WHERE id = ?', args: [hidden ? 0 : 1, id] });
    }
    await syncStockVisibility(id);
    await logAction(req.user.username, 'تعديل مخزون', `تم تعديل المخزون/الظهور للمنتج ${p.name}`);
    res.json({ success: true, product: await getProductWithRelations(id) });
  } catch (err) {
    if (err instanceof StockError) return res.status(400).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/products/:id', authMiddleware, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const product = await getProductWithRelations(id);
    if (product) {
      await saveToTrash('product', id, product.name, product, req.user);
      await logAction(req.user.username, 'حذف منتج', `تم حذف المنتج ${product.name}`);
    }
    await runBatch([
      ...deleteProductRelations(id),
      { sql: 'UPDATE order_items SET product_id = NULL WHERE product_id = ?', args: [id] },
      { sql: 'DELETE FROM products WHERE id = ?', args: [id] }
    ]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 7) ORDERS
// ============================================================
const cleanText = (value, max) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
// "0550 12 34 56" أو "+213 550 12 34 56" ← "0550123456"
const cleanPhone = (value) => String(value ?? '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d))
  .replace(/[^\d+]/g, '').replace(/^(\+|00)213/, '0').replace(/^00/, '0');

// يطابق سطراً من السلة مع المنتج الحقيقي: الاسم واللون والعمر والسعر من قاعدة البيانات، لا مما أرسله المتصفح
function resolveCartItem(it, product) {
  const outdated = (msg) => new StockError(msg, product.id, 'CART_OUTDATED');
  const options = product.isSet ? (product.combos || []) : product.colors;
  let option = options[parseInt(it.colorIndex)];
  if (it.colorName && (!option || option.name !== it.colorName)) option = options.find(o => o.name === it.colorName);
  if (!option) throw outdated(`اللون الذي اخترته من "${product.name}" لم يعد متوفراً — اختره من جديد`);

  const age = String(it.age ?? '');
  const ages = !product.isSet ? product.ages.filter(a => !option.soldAges.includes(a))
    : option.availableAges.length ? option.availableAges : product.ages;
  if (product.ages.length && !ages.includes(age)) throw outdated(`العمر الذي اخترته من "${product.name}" لم يعد متوفراً — اختره من جديد`);

  const price = Number(product.price);
  if (it.price !== undefined && Number(it.price) !== price) {
    throw new StockError(`تغيّر سعر "${product.name}" إلى ${price.toLocaleString('en-US')} د.ج — راجع المبلغ ثم أكّد الطلب`, product.id, 'PRICE_CHANGED');
  }
  const qty = parseInt(it.qty);
  const media = (option.images || []).filter(Boolean);
  return {
    product_id: product.id, product_name: product.name,
    color_name: product.isSet ? `${option.name} (${option.parts.map(p => `${p.label}: ${p.name}`).join('، ')})` : option.name,
    color_hex: product.isSet ? (option.parts[0]?.hex || '') : option.hex,
    age_label: age, quantity: qty, unit_price: price, total_price: qty * price,
    product_image: media.find(u => !isVideoUrl(u)) || media[0] || ''
  };
}

async function findOrderByClientRef(ref) {
  if (!ref) return null;
  const r = await db.execute({ sql: 'SELECT id, order_number, total FROM orders WHERE client_ref = ?', args: [ref] });
  const o = r.rows[0];
  return o ? { success: true, orderId: o.order_number, displayId: `ORD-${o.id}`, id: o.id, total: o.total } : null;
}

// حماية من الطلبات الوهمية: حدّ لكل رقم هاتف في اليوم، وحدّ لكل اتصال بالإنترنت في الساعة.
// حدّ الاتصال أوسع لأن زبائن كثيرين على شبكة الهاتف نفسها قد يظهرون بعنوان واحد
const ORDERS_PER_PHONE = Number(process.env.ORDERS_PER_PHONE) || 4;
const ORDERS_PER_DEVICE = Number(process.env.ORDERS_PER_DEVICE) || 15;
class OrderLimitError extends Error {}
// يعيد رقم المحاولة لحذفها إذا لم يكتمل الطلب. الشرط داخل INSERT نفسه حتى لا تتجاوزه طلبات أُرسلت في اللحظة نفسها
async function noteOrderAttempt(req, phone) {
  const ip = String(req.ip || '').replace(/^::ffff:/, '');
  const network = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; // IPv6: الجهاز الواحد يملك عناوين كثيرة
  const device = crypto.createHmac('sha256', String(process.env.TURSO_AUTH_TOKEN || 'nova')).update(network).digest('hex').slice(0, 24);
  let result;
  try {
    result = await db.batch([
      `CREATE TABLE IF NOT EXISTS order_attempts (
        id INTEGER PRIMARY KEY AUTOINCREMENT, phone TEXT NOT NULL, device TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`,
      "DELETE FROM order_attempts WHERE created_at < datetime('now', '-1 day')",
      {
        sql: `INSERT INTO order_attempts (phone, device) SELECT ?, ?
              WHERE (SELECT COUNT(*) FROM order_attempts WHERE phone = ?) < ?
                AND (SELECT COUNT(*) FROM order_attempts WHERE device = ? AND created_at >= datetime('now', '-1 hour')) < ?`,
        args: [phone, device, phone, ORDERS_PER_PHONE, device, ORDERS_PER_DEVICE]
      }
    ], 'write');
  } catch (err) { console.error('order limit:', err.message); return null; } // عطل في العدّاد لا يمنع الزبائن من الطلب
  if (!result[2].rowsAffected) throw new OrderLimitError('وصلتنا طلبات كثيرة منك في وقت قصير. إذا أردت طلباً آخر، اتصل بنا أو راسلنا على واتساب.');
  return Number(result[2].lastInsertRowid);
}

app.post('/api/orders', async (req, res) => {
  let reserved = new Map(), attemptId = null;
  const body = req.body || {};
  const clientRef = cleanText(body.clientRef, 80) || null;
  try {
    const firstName = cleanText(body.firstName, 60), lastName = cleanText(body.lastName, 60);
    const wilaya = cleanText(body.wilaya, 60), municipality = cleanText(body.municipality, 80);
    const address = cleanText(body.address, 300), notes = cleanText(body.notes, 500) || null;
    const phone1 = cleanPhone(body.phone1), phone2 = cleanPhone(body.phone2) || null;
    const deliveryMethod = body.deliveryMethod === 'agency' ? 'agency' : 'home';
    const items = body.items;

    if (!firstName || !lastName || !wilaya || !municipality || !address) {
      return res.status(400).json({ error: 'يرجى ملء كل الخانات المطلوبة' });
    }
    if (!/^0[567]\d{8}$/.test(phone1)) return res.status(400).json({ error: 'رقم الهاتف غير صحيح: 10 أرقام تبدأ بـ 05 أو 06 أو 07' });
    if (phone2 && !/^0\d{8,9}$/.test(phone2)) return res.status(400).json({ error: 'رقم الهاتف الثاني غير صحيح' });
    if (!Array.isArray(items) || items.length === 0) return res.status(400).json({ error: 'السلة فارغة' });
    if (items.length > 50 || items.some(it => !it || !parseInt(it.productId) || !(parseInt(it.qty) >= 1) || parseInt(it.qty) > 999)) {
      return res.status(400).json({ error: 'محتوى السلة غير صالح' });
    }

    // نفس الطلب أُعيد إرساله (انقطع الإنترنت بعد وصوله): نعيد الطلب الأول بدل تسجيله مرتين
    const already = await findOrderByClientRef(clientRef);
    if (already) return res.json(already);

    const ids = [...new Set(items.map(it => parseInt(it.productId)))];
    const byId = new Map((await loadProducts(`id IN (${ids.map(() => '?').join(',')})`, ids)).map(p => [p.id, p]));
    const preparedItems = items.map(it => {
      const product = byId.get(parseInt(it.productId));
      if (!product || product.hidden) {
        throw new StockError(`عذراً، المنتج "${product ? product.name : ''}" نفد ولم يعد متوفراً`, parseInt(it.productId));
      }
      return resolveCartItem(it, product);
    });

    // ✅ سعر التوصيل من جدول الأسعار، و0 تعني أن الطريقة غير متاحة لهذه الولاية
    const priceRes = await db.execute({
      sql: 'SELECT price FROM delivery_prices WHERE wilaya = ? AND delivery_type = ?', args: [wilaya, deliveryMethod]
    });
    const finalDeliveryCost = Number(priceRes.rows[0]?.price) || 0;
    if (finalDeliveryCost <= 0) return res.status(400).json({ error: 'طريقة التوصيل هذه غير متاحة لولايتك', code: 'DELIVERY_UNAVAILABLE' });
    if (body.deliveryCost !== undefined && Number(body.deliveryCost) !== finalDeliveryCost) {
      throw new StockError(`تغيّر سعر التوصيل إلى ${finalDeliveryCost.toLocaleString('en-US')} د.ج — راجع المجموع ثم أكّد الطلب`, null, 'PRICE_CHANGED');
    }

    const subtotal = preparedItems.reduce((sum, pi) => sum + pi.total_price, 0);
    const total = subtotal + finalDeliveryCost;
    const orderNumber = `ORD-${Date.now()}-${crypto.randomInt(100, 1000)}`;

    attemptId = await noteOrderAttempt(req, phone1);

    // ✅ حجز القطع من المخزون قبل تسجيل الطلب
    reserved = await reserveStock(preparedItems.map(pi => ({ productId: pi.product_id, qty: pi.quantity })), { onlyVisible: true });

    // الزبون والطلب وسطوره تُسجَّل كلها معاً أو لا يُسجَّل شيء
    const customerSql = '(SELECT id FROM customers WHERE phone = ?)';
    const orderSql = '(SELECT id FROM orders WHERE order_number = ?)';
    await runBatch([
      {
        sql: `INSERT INTO customers (first_name, last_name, phone, phone2, wilaya, municipality, address, total_orders, total_spent)
              VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
              ON CONFLICT(phone) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, phone2 = excluded.phone2,
                wilaya = excluded.wilaya, municipality = excluded.municipality, address = excluded.address,
                total_orders = customers.total_orders + 1, total_spent = customers.total_spent + excluded.total_spent, updated_at = datetime('now')`,
        args: [firstName, lastName, phone1, phone2, wilaya, municipality, address, total]
      },
      {
        sql: `INSERT INTO orders
          (order_number, client_ref, customer_id, first_name, last_name, phone1, phone2, wilaya, municipality, address,
           delivery_method, delivery_cost, subtotal, total, notes)
          VALUES (?, ?, ${customerSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [orderNumber, clientRef, phone1, firstName, lastName, phone1, phone2, wilaya, municipality, address,
          deliveryMethod, finalDeliveryCost, subtotal, total, notes]
      },
      ...preparedItems.map(pi => ({
        sql: `INSERT INTO order_items (order_id, product_id, product_name, color_name, color_hex, age_label, quantity, unit_price, total_price, product_image, stock_deducted)
              VALUES (${orderSql}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [orderNumber, pi.product_id, pi.product_name, pi.color_name, pi.color_hex, pi.age_label, pi.quantity, pi.unit_price,
          pi.total_price, pi.product_image, reserved.has(pi.product_id) ? pi.quantity : 0]
      })),
      ...preparedItems.map(pi => ({ sql: 'UPDATE products SET sales_count = sales_count + ? WHERE id = ?', args: [pi.quantity, pi.product_id] })),
      { sql: `INSERT INTO order_status_history (order_id, status, note) VALUES (${orderSql}, 'pending', 'تم إنشاء الطلب')`, args: [orderNumber] }
    ]);
    reserved = new Map(); // الطلب سُجّل: القطع أصبحت مرتبطة به
    attemptId = null;
    const orderId = Number((await db.execute({ sql: 'SELECT id FROM orders WHERE order_number = ?', args: [orderNumber] })).rows[0].id);
    const displayId = `ORD-${orderId}`;

    try {
      const itemsText = preparedItems.map((pi, i) =>
        `<b>${i + 1}.</b> ${escapeTelegram(pi.product_name)}\n` +
        `   🎨 ${escapeTelegram(pi.color_name || '—')} | 👶 ${escapeTelegram(pi.age_label || '—')}\n` +
        `   📦 ${pi.quantity} × ${pi.unit_price.toLocaleString()} = <b>${pi.total_price.toLocaleString()} د.ج</b>`
      ).join('\n\n');

      const deliveryLabel = { home: 'المنزل', agency: 'الوكالة' }[deliveryMethod] || 'المنزل';

      const telegramMessage =
        `🛒 <b>طلب جديد وصل!</b>\n\n` +
        `🔢 <b>رقم الطلب:</b> ${displayId}\n` +
        `🕐 <b>الوقت:</b> ${new Date().toLocaleString('ar-DZ', { timeZone: 'Africa/Algiers' })}\n\n` +
        `👤 <b>الاسم:</b> ${escapeTelegram(firstName)} ${escapeTelegram(lastName)}\n` +
        `📞 <b>الهاتف 1:</b> ${escapeTelegram(phone1)}\n` +
        (phone2 ? `📞 <b>الهاتف 2:</b> ${escapeTelegram(phone2)}\n` : '') +
        `📍 <b>الولاية:</b> ${escapeTelegram(wilaya)}\n` +
        `🏘️ <b>البلدية:</b> ${escapeTelegram(municipality)}\n` +
        `🏠 <b>العنوان:</b> ${escapeTelegram(address)}\n\n` +
        `📦 <b>المنتجات:</b>\n${itemsText}\n\n` +
        `🚚 <b>التوصيل:</b> ${deliveryLabel} — ${finalDeliveryCost.toLocaleString()} د.ج\n` +
        `💰 <b>الإجمالي المطلوب:</b> <b>${total.toLocaleString()} د.ج</b>`;

      const ok = await sendTelegramMessage(telegramMessage);
      if (!ok) console.warn('⚠️ Telegram message not sent successfully to some chats');
    } catch (tgErr) {
      console.error('❌ Telegram prep failed:', tgErr.message);
    }

    res.json({ success: true, orderId: orderNumber, displayId, id: orderId, total });
  } catch (err) {
    if (err instanceof OrderLimitError) return res.status(429).json({ error: err.message, code: 'TOO_MANY_ORDERS' });
    if (attemptId) await db.execute({ sql: 'DELETE FROM order_attempts WHERE id = ?', args: [attemptId] }).catch(() => {});
    if (err instanceof StockError) return res.status(409).json({ error: err.message, code: err.code, productId: err.productId });
    for (const [productId, qty] of reserved) await returnStock(productId, qty).catch(() => {});
    // ضغطتان في نفس اللحظة: الثانية تصطدم بـ client_ref فنعيد الطلب الأول
    const already = await findOrderByClientRef(clientRef).catch(() => null);
    if (already) return res.json(already);
    console.error('POST /orders:', err);
    await logError(err, req, 'create-order');
    res.status(500).json({ error: 'حدث خطأ أثناء تسجيل الطلب، حاول من جديد' });
  }
});

app.get('/api/orders', authMiddleware, async (req, res) => {
  try {
    const { status } = req.query;
    let sql = 'SELECT * FROM orders';
    const args = [];
    if (status && status !== 'all') { sql += ' WHERE status = ?'; args.push(status); }
    sql += ' ORDER BY created_at DESC, id DESC';
    const [result, allItems, deliveries, wilayas] = await db.batch([
      { sql, args },
      'SELECT * FROM order_items ORDER BY id',
      "SELECT order_id, MAX(created_at) AS at FROM order_status_history WHERE status = 'delivered' GROUP BY order_id",
      'SELECT name, code FROM wilayas'
    ], 'read');
    const wilayaCodes = new Map(wilayas.rows.map(w => [w.name, w.code]));
    const deliveredAt = new Map(deliveries.rows.map(d => [d.order_id, toIso(d.at)]));
    const itemsOf = groupBy(allItems.rows, 'order_id');
    const orders = [];
    for (const o of result.rows) {
      const place = o.tracking_number ? findCommune(wilayaCodes.get(o.wilaya), o.municipality) : null; // بالفرنسية لوثيقة التسليم
      orders.push({
        id: o.id, displayId: `ORD-${o.id}`, orderId: o.order_number, firstName: o.first_name, lastName: o.last_name,
        phone1: o.phone1, phone2: o.phone2, wilaya: o.wilaya, municipality: o.municipality, address: o.address,
        deliveryMethod: o.delivery_method, deliveryCost: o.delivery_cost, subtotal: o.subtotal,
        discount: o.discount, total: o.total, status: o.status, notes: o.notes, adminNotes: o.admin_notes,
        trackingNumber: o.tracking_number || null,
        shippingStatus: o.shipping_status || null, shippingRaw: o.shipping_raw || null,
        shippingCheckedAt: toIso(o.shipping_checked_at) || null, shippingSentAt: toIso(o.shipping_sent_at) || null,
        ...(place ? { courierWilaya: place.wilaya, courierCommune: place.name } : {}),
        deliveredAt: o.status === 'delivered' ? deliveredAt.get(o.id) || null : null,
        createdAt: toIso(o.created_at), updatedAt: toIso(o.updated_at),
        items: (itemsOf.get(o.id) || []).map(r => ({
          productId: r.product_id, productName: r.product_name, colorName: r.color_name,
          colorHex: r.color_hex, age: r.age_label, qty: r.quantity, price: r.unit_price,
          total: r.total_price, image: r.product_image
        }))
      });
    }
    res.json(orders);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/orders/:id', authMiddleware, async (req, res) => {
  try {
    const key = req.params.id;
    const result = await db.execute({ sql: 'SELECT * FROM orders WHERE order_number = ? OR id = ?', args: [key, parseInt(key) || 0] });
    if (result.rows.length === 0) return res.status(404).json({ error: 'الطلب غير موجود' });
    const o = result.rows[0];
    const itemsRes = await db.execute({ sql: 'SELECT * FROM order_items WHERE order_id = ?', args: [o.id] });
    const historyRes = await db.execute({ sql: 'SELECT * FROM order_status_history WHERE order_id = ? ORDER BY created_at DESC', args: [o.id] });
    res.json({ ...o, orderId: o.order_number, items: itemsRes.rows, statusHistory: historyRes.rows });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/orders/:id/status', authMiddleware, async (req, res) => {
  try {
    const { status } = req.body;
    const valid = ['pending', 'confirmed', 'out_for_delivery', 'delivered', 'cancelled'];
    if (!valid.includes(status)) return res.status(400).json({ error: 'حالة غير صالحة' });
    const key = req.params.id;
    const orderRes = await db.execute({
      sql: 'SELECT id, order_number, status FROM orders WHERE order_number = ? OR id = ?',
      args: [key, parseInt(key) || 0]
    });
    if (orderRes.rows.length === 0) return res.status(404).json({ error: 'الطلب غير موجود' });
    const orderId = orderRes.rows[0].id;
    const orderNumber = orderRes.rows[0].order_number;
    const oldStatus = orderRes.rows[0].status;
    if (oldStatus === 'cancelled' && status !== 'cancelled') await deductOrderStock(orderId);
    await db.execute({ sql: `UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ?`, args: [status, orderId] });
    await db.execute({ sql: `INSERT INTO order_status_history (order_id, status, changed_by_user_id, note) VALUES (?, ?, ?, ?)`, args: [orderId, status, req.user.user_id, 'تم التحديث من لوحة التحكم'] });
    if (status === 'cancelled') await releaseOrderStock(orderId);
    await logAction(req.user.username, 'تغيير حالة طلب', `تم تغيير حالة الطلب ${orderNumber} من ${oldStatus} إلى ${status}`);
    res.json({ success: true });
  } catch (err) {
    if (err instanceof StockError) return res.status(409).json({ error: err.message });
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/orders/:id', authMiddleware, async (req, res) => {
  try {
    const key = req.params.id;
    const orderRes = await db.execute({
      sql: 'SELECT * FROM orders WHERE order_number = ? OR id = ?',
      args: [key, parseInt(key) || 0]
    });
    if (orderRes.rows.length === 0) return res.status(404).json({ error: 'الطلب غير موجود' });
    const o = orderRes.rows[0];
    const itemsRes = await db.execute({ sql: 'SELECT * FROM order_items WHERE order_id = ?', args: [o.id] });
    const historyRes = await db.execute({ sql: 'SELECT * FROM order_status_history WHERE order_id = ?', args: [o.id] });
    const fullOrder = { ...o, items: itemsRes.rows, statusHistory: historyRes.rows };
    await saveToTrash('order', o.order_number, `${o.first_name} ${o.last_name} — ${o.total} د.ج`, fullOrder, req.user);
    await logAction(req.user.username, 'حذف طلب', `تم حذف الطلب ${o.order_number}`);
    // طلب لم يخرج للتوصيل بعد: قطعه ترجع إلى المخزون
    if (['pending', 'confirmed'].includes(o.status)) await releaseOrderStock(o.id);
    await runBatch([
      { sql: 'DELETE FROM order_items WHERE order_id = ?', args: [o.id] },
      { sql: 'DELETE FROM order_status_history WHERE order_id = ?', args: [o.id] },
      { sql: 'DELETE FROM orders WHERE id = ?', args: [o.id] }
    ]);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 7.b) ECOTRACK SHIPPING INTEGRATION ✅ محدّث (v4)
// ============================================================
app.post('/api/shipping/test-ecotrack', authMiddleware, adminMiddleware, async (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: 'Token مفقود' });
  try {
    await ecotrack(String(token).trim()).check();
    res.json({ message: 'الاتصال ناجح ✓ — Token صحيح' });
  } catch (err) {
    await logError(err, req, 'ecotrack-test');
    res.status(400).json({ error: err.message });
  }
});

async function readEcotrackToken() {
  return String((await db.execute("SELECT value FROM settings WHERE key = 'ecotrackToken'")).rows[0]?.value || '').trim();
}
const NO_TOKEN = 'إعدادات Ecotrack غير مهيأة — أضف الـ Token من لوحة التحكم';
// طرد انتهى أمره عند شركة التوصيل: يمكن إرسال الطلب من جديد
const RESENDABLE = ['returned', 'cancelled', 'removed'];
const MAX_PARCELS = 20; // في المرة الواحدة: حد Ecotrack 50 طلباً في الدقيقة

// يقرأ الطلبات المختارة ويطبّق عليها عملاً، والخطأ في طلب لا يوقف الباقي
async function eachOrder(req, res, type, work) {
  const ids = [...new Set([].concat(req.body?.orderIds || []).map(String))];
  if (!ids.length) return res.status(400).json({ error: 'لا توجد طلبات محددة' });
  if (ids.length > MAX_PARCELS) return res.status(400).json({ error: `اختر ${MAX_PARCELS} طلباً على الأكثر في المرة الواحدة` });
  const result = { success: false, done: 0, failed: 0, errors: [], tracking: [] };
  try {
    const token = await readEcotrackToken();
    if (!token) return res.status(400).json({ error: NO_TOKEN });
    const api = ecotrack(token);
    const { rows } = await db.execute({ sql: `SELECT * FROM orders WHERE order_number IN (${ids.map(() => '?').join(', ')})`, args: ids });
    const orders = new Map(rows.map(o => [o.order_number, o]));
    for (const id of ids) {
      const o = orders.get(id);
      try {
        if (!o) throw new Error('الطلب غير موجود');
        result.tracking.push({ orderId: id, tracking: await work(api, o, ids) });
        result.done++;
      } catch (err) {
        result.failed++;
        result.errors.push({ orderId: id, displayId: o ? `ORD-${o.id}` : id, error: err.message });
        await logError(err, req, type, { orderNumber: id });
        if (['bad_token', 'rate_limited'].includes(err.code)) { // الباقي سيفشل لنفس السبب
          for (const rest of ids.slice(ids.indexOf(id) + 1)) {
            result.failed++;
            result.errors.push({ orderId: rest, displayId: orders.has(rest) ? `ORD-${orders.get(rest).id}` : rest, error: err.message });
          }
          break;
        }
      }
    }
    result.success = result.done > 0;
    result.created = result.done;
    res.json(result);
  } catch (err) {
    await logError(err, req, type);
    res.status(500).json({ error: err.message });
  }
}
const addHistory = (o, status, req, note) => ({
  sql: 'INSERT INTO order_status_history (order_id, status, changed_by_user_id, note) VALUES (?, ?, ?, ?)', args: [o.id, status, req.user.user_id, note]
});

// 1) إضافة الطرد إلى Ecotrack: يبقى "جاهزاً للإرسال" حتى يُؤكَّد
app.post('/api/shipping/push-to-ecotrack', authMiddleware, adminMiddleware, async (req, res) => {
  const wilayaCodes = new Map((await db.execute('SELECT name, code FROM wilayas').catch(() => ({ rows: [] }))).rows.map(w => [w.name, Number(w.code)]));
  let waiting = null;
  return eachOrder(req, res, 'ecotrack-push', async (api, o) => {
    if (o.tracking_number && !RESENDABLE.includes(o.shipping_status)) throw new Error(`تم إرسال الطلب مسبقاً (رقم التتبع: ${o.tracking_number})`);
    if (o.status === 'cancelled') throw new Error('الطلب ملغى — غيّر حالته أولاً قبل إرساله للتوصيل');
    if (o.status === 'delivered') throw new Error('الطلب مُسلَّم — غيّر حالته أولاً قبل إرساله من جديد');
    const phone = cleanPhone(o.phone1), phone2 = cleanPhone(o.phone2 || '');
    if (!/^0[567]\d{8}$/.test(phone)) throw new Error('رقم هاتف غير صالح (يجب أن يبدأ بـ 05/06/07 ومكون من 10 أرقام)');
    const wilaya = wilayaCodes.get(o.wilaya);
    if (!wilaya) throw new Error('رمز الولاية غير موجود: ' + o.wilaya);
    const commune = findCommune(wilaya, o.municipality);
    if (!commune) throw new Error('البلدية غير موجودة في قائمة Ecotrack: ' + o.municipality);
    const toDesk = o.delivery_method === 'agency'; // كما اختار الزبون في الطلب، دون أي تغيير يدوي
    if (toDesk && !commune.hasDesk) throw new Error('لا توجد وكالة لشركة التوصيل في بلدية ' + o.municipality);

    // نحجز الطلب أولاً: ضغطتان في نفس اللحظة لا تنشئان طردين
    const claim = await db.execute({
      sql: `UPDATE orders SET shipping_status = 'sending', shipping_checked_at = datetime('now')
            WHERE id = ? AND tracking_number IS ? AND shipping_status IS ?
              AND (shipping_status IS NOT 'sending' OR shipping_checked_at < datetime('now', '-1 minutes'))`,
      args: [o.id, o.tracking_number, o.shipping_status]
    });
    if (!claim.rowsAffected) throw new Error('هذا الطلب يُرسل الآن، انتظر قليلاً');
    let tracking;
    try {
      if (!waiting) waiting = await api.waiting().catch(e => { if (e.code === 'bad_token') throw e; return new Map(); });
      const { rows: items } = await db.execute({ sql: 'SELECT product_name, quantity FROM order_items WHERE order_id = ?', args: [o.id] });
      // الرقم القصير: الطويل يجعل الباركود يغطي مربع QR في الملصق
      const reference = `ORD-${o.id}`;
      tracking = waiting.get(`${reference}|${phone.slice(-9)}`) || await api.create({
        reference,
        nom_client: `${o.first_name || ''} ${o.last_name || ''}`.trim().slice(0, 255),
        telephone: phone,
        ...(/^0\d{8,9}$/.test(phone2) && phone2 !== phone ? { telephone_2: phone2 } : {}),
        adresse: String(o.address || o.municipality).slice(0, 255),
        commune: commune.name,
        code_wilaya: wilaya,
        montant: Number(o.total) || 0,
        produit: (items.map(i => `${i.product_name} x${i.quantity}`).join(', ') || 'منتج').slice(0, 255),
        ...(o.admin_notes ? { remarque: String(o.admin_notes).slice(0, 255) } : {}),
        type: 1,
        stop_desk: toDesk ? 1 : 0
      });
    } catch (err) {
      await db.execute({ sql: "UPDATE orders SET shipping_status = ? WHERE id = ? AND shipping_status = 'sending'", args: [o.shipping_status === 'sending' ? null : o.shipping_status, o.id] });
      if (err.code === 'no_answer') err.message = 'لم يصل رد من Ecotrack. تحقق في موقعهم: إذا لم تجد الطرد أعد الإرسال';
      throw err;
    }
    await runBatch([
      { sql: `UPDATE orders SET tracking_number = ?, shipping_status = 'ready', shipping_raw = NULL, shipping_checked_at = NULL, shipping_notified = NULL,
                shipping_sent_at = datetime('now'), status = 'confirmed', updated_at = datetime('now') WHERE id = ?`, args: [tracking, o.id] },
      addHistory(o, 'confirmed', req, 'أُضيف إلى Ecotrack وينتظر تأكيد الإرسال')
    ]);
    await logAction(req.user.username, 'إرسال إلى Ecotrack', `أُضيف الطلب ${o.order_number} — رقم التتبع: ${tracking}`);
    return tracking;
  });
});

const requireReady = (o) => {
  if (!o.tracking_number) throw new Error('الطلب لم يُضف إلى Ecotrack بعد');
  if (o.shipping_status !== 'ready') throw new Error('هذا الطرد ليس في مرحلة "جاهز للإرسال"');
};

// 2) تأكيد الإرسال: بعده لا يمكن تعديل الطرد ولا حذفه
app.post('/api/shipping/ship', authMiddleware, adminMiddleware, (req, res) => eachOrder(req, res, 'ecotrack-ship', async (api, o) => {
  requireReady(o);
  if (o.status === 'cancelled') throw new Error('الطلب ملغى: احذف الطرد بدل إرساله');
  try { await api.ship(o.tracking_number); }
  catch (err) {
    if (['bad_token', 'rate_limited'].includes(err.code)) throw err;
    // ربما أُكّد فعلاً (من موقع Ecotrack، أو ضاع الرد): الحالة عندهم هي التي تحسم
    const now = await api.states([o.tracking_number]).then(m => m.get(o.tracking_number)).catch(() => null);
    if (!now || now instanceof Error || ['ready', 'unknown', 'cancelled'].includes(now.status)) throw err;
  }
  await runBatch([
    { sql: `UPDATE orders SET shipping_status = 'created', shipping_raw = NULL, shipping_checked_at = datetime('now'),
              status = CASE WHEN status IN ('pending', 'confirmed') THEN 'out_for_delivery' ELSE status END, updated_at = datetime('now')
            WHERE id = ? AND tracking_number = ?`, args: [o.id, o.tracking_number] },
    addHistory(o, 'out_for_delivery', req, 'تأكيد الإرسال في Ecotrack')
  ]);
  await logAction(req.user.username, 'تأكيد إرسال طرد', `الطلب ${o.order_number} — رقم التتبع: ${o.tracking_number}`);
  return o.tracking_number;
}));

// 3) حذف طرد لم يؤكَّد إرساله: الطلب يبقى في المتجر ويمكن إرساله من جديد
app.post('/api/shipping/remove', authMiddleware, adminMiddleware, (req, res) => eachOrder(req, res, 'ecotrack-remove', async (api, o) => {
  requireReady(o);
  try { await api.remove(o.tracking_number); }
  catch (err) { if (err.code !== 'not_found') throw err; }
  await db.execute({
    sql: `UPDATE orders SET tracking_number = NULL, shipping_status = NULL, shipping_raw = NULL, shipping_checked_at = NULL, shipping_sent_at = NULL,
            status = CASE WHEN status = 'out_for_delivery' THEN 'confirmed' ELSE status END, updated_at = datetime('now') WHERE id = ? AND tracking_number = ?`,
    args: [o.id, o.tracking_number]
  });
  await logAction(req.user.username, 'حذف طرد من Ecotrack', `الطلب ${o.order_number} — رقم التتبع: ${o.tracking_number}`);
  return o.tracking_number;
}));

// 4) الملصقات في ملف PDF واحد: صفحة لكل طرد، بالحجم المختار في حساب Ecotrack
app.post('/api/shipping/labels', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const ids = [...new Set([].concat(req.body?.orderIds || []).map(String))];
    if (!ids.length) return res.status(400).json({ error: 'لا توجد طلبات محددة' });
    if (ids.length > MAX_PARCELS) return res.status(400).json({ error: `اختر ${MAX_PARCELS} طلباً على الأكثر في المرة الواحدة` });
    const token = await readEcotrackToken();
    if (!token) return res.status(400).json({ error: NO_TOKEN });
    const { rows } = await db.execute({ sql: `SELECT id, order_number, tracking_number FROM orders WHERE order_number IN (${ids.map(() => '?').join(', ')})`, args: ids });
    const orders = ids.map(id => rows.find(o => o.order_number === id)).filter(o => o?.tracking_number);
    if (!orders.length) return res.status(400).json({ error: 'أضف الطلب إلى Ecotrack أولاً حتى يكون له ملصق' });
    const api = ecotrack(token), files = [];
    for (let i = 0; i < orders.length; i += 5) {
      files.push(...await Promise.all(orders.slice(i, i + 5).map(o => api.label(o.tracking_number).catch(e => { e.message = `ORD-${o.id}: ${e.message}`; throw e; }))));
    }
    let pdf = files[0];
    if (files.length > 1) {
      const { PDFDocument } = require('pdf-lib');
      const all = await PDFDocument.create();
      for (const file of files) {
        const one = await PDFDocument.load(file, { ignoreEncryption: true });
        (await all.copyPages(one, one.getPageIndices())).forEach(page => all.addPage(page));
      }
      pdf = Buffer.from(await all.save());
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdf);
  } catch (err) {
    await logError(err, req, 'ecotrack-label');
    res.status(err.name === 'EcotrackError' ? 502 : 500).json({ error: err.message });
  }
});

// ============================================================
// 7.b2) ECOTRACK TRACKING — حالة الطلب تتحدث وحدها من شركة التوصيل
// ============================================================
const SHIPPING_FINAL = ['delivered', 'returned', 'cancelled', 'lost', 'removed'];
const SYNC_BATCH = 12;          // طرود في كل دفعة (Ecotrack يسمح بـ 50 سؤالاً في الدقيقة)
const SYNC_EVERY_MINUTES = 10;  // لا نسأل عن نفس الطرد أكثر من مرة كل 10 دقائق

// تاريخ التسليم كما سجلته شركة التوصيل، أو الآن إذا كان غير منطقي
function deliveryTime(value, orderCreatedAt) {
  const t = new Date(value || NaN).getTime(), created = new Date(toIso(orderCreatedAt)).getTime();
  const ok = Number.isFinite(t) && t <= Date.now() && t >= created;
  return new Date(ok ? t : Date.now()).toISOString().slice(0, 19).replace('T', ' ');
}

async function syncShipping(force) {
  const result = { configured: true, checked: 0, failed: 0, remaining: 0, delivered: [], returned: [], error: null };
  const token = await readEcotrackToken();
  if (!token) return { ...result, configured: false };

  const due = await db.execute({
    sql: `SELECT id, order_number, tracking_number, shipping_status, subtotal, created_at, COUNT(*) OVER () AS due
          FROM orders
          WHERE tracking_number <> '' AND status NOT IN ('delivered', 'cancelled')
            AND COALESCE(shipping_status, '') NOT IN (${SHIPPING_FINAL.map(() => '?').join(', ')})
            AND (shipping_checked_at IS NULL OR shipping_checked_at <= datetime('now', ?))
          ORDER BY shipping_checked_at, id LIMIT ?`,
    args: [...SHIPPING_FINAL, force ? '-1 minutes' : `-${SYNC_EVERY_MINUTES} minutes`, SYNC_BATCH]
  });
  if (!due.rows.length) return result;
  result.remaining = Number(due.rows[0].due) - due.rows.length;
  // نحجزها أولاً حتى لا تسأل صفحتان مفتوحتان عن نفس الطرود
  await db.execute({
    sql: `UPDATE orders SET shipping_checked_at = datetime('now') WHERE id IN (${due.rows.map(() => '?').join(', ')})`,
    args: due.rows.map(o => o.id)
  });

  let states;
  try { states = await ecotrack(token).states(due.rows.map(o => o.tracking_number)); }
  catch (e) { return { ...result, failed: due.rows.length, error: e.message }; }
  await Promise.all(due.rows.map(async (o) => {
    try {
      let parcel = states.get(o.tracking_number);
      // حذفه أحد من موقع Ecotrack، أو حذفه Ecotrack لأنه بقي شهراً دون تأكيد
      if (parcel?.code === 'not_found' && o.shipping_status === 'ready') parcel = { status: 'removed', raw: 'لم يعد موجوداً في Ecotrack' };
      if (!parcel || parcel instanceof Error) throw parcel || new Error('لا توجد معلومات عن الطرد');
      result.checked++;
      // أُكّد إرساله من موقع Ecotrack مباشرة
      if (!['ready', 'removed', 'cancelled', 'unknown'].includes(parcel.status)) {
        const shipped = await db.execute({
          sql: "UPDATE orders SET status = 'out_for_delivery', updated_at = datetime('now') WHERE id = ? AND tracking_number = ? AND shipping_status = 'ready' AND status IN ('pending', 'confirmed')",
          args: [o.id, o.tracking_number]
        });
        if (shipped.rowsAffected) await db.execute({
          sql: "INSERT INTO order_status_history (order_id, status, note) VALUES (?, 'out_for_delivery', 'تحديث تلقائي من Ecotrack')", args: [o.id]
        });
      }
      if (parcel.status === 'delivered') {
        // الشرط داخل الأمر نفسه: لا يُسجَّل التسليم مرتين ولا نغيّر طلباً ألغاه الأدمن في هذه اللحظة
        const upd = await db.execute({
          sql: `UPDATE orders SET status = 'delivered', shipping_status = 'delivered', shipping_raw = ?, updated_at = datetime('now')
                WHERE id = ? AND tracking_number = ? AND status NOT IN ('delivered', 'cancelled')`,
          args: [parcel.raw || null, o.id, o.tracking_number]
        });
        if (!upd.rowsAffected) return;
        await db.execute({
          sql: 'INSERT INTO order_status_history (order_id, status, note, created_at) VALUES (?, ?, ?, ?)',
          args: [o.id, 'delivered', 'تحديث تلقائي من Ecotrack', deliveryTime(parcel.at, o.created_at)]
        });
        await logAction('Ecotrack', 'تسليم تلقائي', `وصل الطلب ${o.order_number} — رقم التتبع: ${o.tracking_number}`);
        result.delivered.push({ displayId: `ORD-${o.id}`, subtotal: Number(o.subtotal) || 0 });
      } else {
        await db.execute({
          // إذا تغيّرت الحالة عندنا أثناء السؤال (أُكّد الإرسال مثلاً) فالجواب قديم
          sql: 'UPDATE orders SET shipping_status = ?, shipping_raw = ? WHERE id = ? AND tracking_number = ? AND shipping_status IS ?',
          args: [parcel.status, parcel.raw || null, o.id, o.tracking_number, o.shipping_status]
        });
        if (parcel.status === 'returned') result.returned.push({ displayId: `ORD-${o.id}` });
      }
    } catch (e) {
      result.failed++;
      result.error = e.message;
      console.warn(`[Ecotrack] track ORD-${o.id}:`, e.message);
    }
  }));
  return result;
}

// ==================== رسائل تيليجرام عن الطرود ====================
const RESTOCK_HINT = 'عندما تستلم القطعة غيّر حالة الطلب إلى "ملغى" حتى ترجع إلى المخزون.';
const PARCEL_NEWS = {
  delivered: ['✅', 'تم تسليم الطلب'],
  return_in_transit: ['↩️', 'الطلب في طريق الرجوع إليك', 'يمكنك الاتصال بالزبون لمعرفة السبب.'],
  returned: ['📦', 'رجع الطلب إليك', RESTOCK_HINT],
  cancelled: ['❌', 'ألغت شركة التوصيل الطلب', RESTOCK_HINT],
  lost: ['⚠️', 'شركة التوصيل سجّلت الطلب مفقوداً', 'اتصل بشركة التوصيل.']
};
function parcelNews(o) {
  const [icon, title, hint] = PARCEL_NEWS[o.shipping_status], amount = (n) => `${(Number(n) || 0).toLocaleString('en-US')} د.ج`;
  return [
    `${icon} <b>${title} ORD-${o.id}</b>`,
    `👤 ${escapeTelegram(o.first_name)} ${escapeTelegram(o.last_name)} — ${escapeTelegram(o.phone1)}`,
    `📍 ${escapeTelegram(o.wilaya)} — ${escapeTelegram(o.municipality)}`,
    `🚚 رقم التتبع: ${escapeTelegram(o.tracking_number)}`,
    o.shipping_status === 'delivered' ? `💰 أُضيف إلى صافي الأرباح: <b>${amount(o.subtotal)}</b>` : `💰 قيمة الطلب دون التوصيل: ${amount(o.subtotal)}`,
    o.shipping_status !== 'delivered' && o.shipping_raw ? `📝 عند شركة التوصيل: ${escapeTelegram(o.shipping_raw)}` : '',
    hint ? `👉 ${hint}` : ''
  ].filter(Boolean).join('\n');
}
// كل حالة تُرسل مرة واحدة: نسجّلها على الطلب قبل الإرسال، ونلغي التسجيل إذا فشل حتى تُعاد المحاولة (خلال يومين)
async function notifyParcels() {
  const { rows } = await db.execute({
    sql: `SELECT id, first_name, last_name, phone1, wilaya, municipality, tracking_number, subtotal, shipping_status, shipping_raw FROM orders
          WHERE shipping_status IN (${Object.keys(PARCEL_NEWS).map(() => '?').join(', ')}) AND tracking_number <> ''
            AND shipping_notified IS NOT shipping_status AND shipping_checked_at >= datetime('now', '-2 days')
          ORDER BY id LIMIT 24`,
    args: Object.keys(PARCEL_NEWS)
  });
  if (!rows.length) return;
  const claims = await db.batch(rows.map(o => ({
    sql: 'UPDATE orders SET shipping_notified = shipping_status WHERE id = ? AND shipping_status = ? AND shipping_notified IS NOT shipping_status', args: [o.id, o.shipping_status]
  })), 'write');
  const news = rows.filter((_, i) => claims[i].rowsAffected);
  const token = (await db.execute("SELECT value FROM settings WHERE key = 'telegramBotToken'")).rows[0]?.value;
  if (!token || !(await getTelegramChatIds()).length) return; // البوت غير مفعّل: لا رسائل متراكمة عند تفعيله لاحقاً
  for (let i = 0; i < news.length; i += 8) { // عدة طلبات في رسالة واحدة: تيليجرام يرفض الرسائل الكثيرة المتتابعة
    const group = news.slice(i, i + 8);
    if (await sendTelegramMessage(group.map(parcelNews).join('\n\n━━━━━━━━━━\n\n'), { anyChat: true })) continue;
    await runBatch(group.map(o => ({ sql: 'UPDATE orders SET shipping_notified = NULL WHERE id = ? AND shipping_notified = ?', args: [o.id, o.shipping_status] })));
  }
}

// يعمل ولوحة التحكم مغلقة: يستدعيه GitHub كل نصف ساعة (.github/workflows/delivery-status.yml)، وزيارات المتجر بينها.
// Vercel يحفظ الرد 10 دقائق، فمهما كثرت الزيارات لا تُسأل شركة التوصيل أكثر من ذلك. والرد لا يكشف شيئاً
app.get('/api/cron/shipping', async (req, res) => {
  try {
    const started = Date.now();
    let result;
    do { result = await syncShipping(false); } while (result.remaining && !result.failed && Date.now() - started < 10000);
    await notifyParcels();
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate, s-maxage=600');
    res.json({ ok: true });
  } catch (err) {
    await logError(err, { path: req.path, method: req.method }, 'ecotrack-sync');
    res.setHeader('Cache-Control', 'no-store');
    res.status(500).json({ ok: false });
  }
});

app.post('/api/shipping/sync', authMiddleware, async (req, res) => {
  const force = req.body?.force === true;
  try {
    const result = await syncShipping(force);
    await notifyParcels();
    if (force && result.failed) await logError(new Error(result.error), req, 'ecotrack-sync', { failed: result.failed });
    res.json(result);
  } catch (err) {
    await logError(err, req, 'ecotrack-sync');
    res.status(500).json({ error: 'تعذّر تحديث الحالات من Ecotrack' });
  }
});

// ============================================================
// 7.c) ECOTRACK DESKS (مؤقت — لمعرفة الوكالات)
// ============================================================
app.get('/api/shipping/list-desks', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const token = await readEcotrackToken();
    if (!token) return res.status(400).json({ error: 'أضف التوكن أولاً' });
    res.json({ success: true, desks: await ecotrack(token).desks() });
  } catch (err) { res.status(502).json({ error: err.message }); }
});

// ============================================================
// 8) SETTINGS ✅ يدعم PUT + POST
// ============================================================
// 🔒 ما يراه الزائر. أي إعداد غير مذكور هنا (توكن Telegram وEcotrack...) يصل للأدمن فقط
const PUBLIC_SETTINGS = new Set([
  'logo', 'storeName', 'phone', 'phones', 'email', 'address',
  'facebook', 'instagram', 'tiktok', 'whatsapp',
  'topBarText', 'searchPlaceholder', 'footerCopyright', 'shippingInfo', 'faqInfo',
  'girlsCard', 'boysCard', 'categoryCards'
]);

async function readSettings(onlyPublic) {
  const result = await db.execute('SELECT key, value FROM settings');
  const settings = {};
  for (const row of result.rows) {
    if (!onlyPublic) settings[row.key] = row.value;
    else if (PUBLIC_SETTINGS.has(row.key)) settings[row.key] = linkStoredImages(row.key, row.value);
  }
  return settings;
}

// الصور المحفوظة كنص طويل داخل الإعدادات (شعار، بطاقات) تصل للزائر كرابط يحفظه المتصفح،
// بدل تحميلها كاملة مع كل فتح للصفحة. الأدمن يستلم القيمة الأصلية كما هي
const STORED_IMAGE = /^data:(image\/(?:png|jpe?g|webp|gif|avif));base64,([A-Za-z0-9+/=]+)$/;
const imageVersion = (value) => crypto.createHash('sha1').update(value).digest('hex').slice(0, 12);
function linkStoredImages(key, value) {
  const link = (name, v) => typeof v === 'string' && STORED_IMAGE.test(v) ? `/api/image/${name}?v=${imageVersion(v)}` : v;
  if (key === 'logo') return link(key, value);
  if (!['girlsCard', 'boysCard', 'categoryCards'].includes(key)) return value;
  try {
    const data = JSON.parse(value);
    if (key !== 'categoryCards') data.image = link(key, data.image);
    else for (const [name, card] of Object.entries(data)) card.image = link(`${key}.${name}`, card.image);
    return JSON.stringify(data);
  } catch (_) { return value; }
}
app.get('/api/image/:name', async (req, res) => {
  try {
    const [key, sub] = req.params.name.split('.');
    if (!['logo', 'girlsCard', 'boysCard', 'categoryCards'].includes(key)) return res.status(404).end();
    const result = await db.execute({ sql: 'SELECT value FROM settings WHERE key = ?', args: [key] });
    let value = result.rows[0]?.value || '';
    if (key !== 'logo') {
      try { const data = JSON.parse(value); value = (key === 'categoryCards' ? data[sub] : data)?.image; } catch (_) { value = ''; }
    }
    const match = STORED_IMAGE.exec(value || '');
    if (!match && key === 'logo' && /^https:\/\//.test(value)) { res.setHeader('Cache-Control', 'no-cache'); return res.redirect(302, value); }
    if (!match) return res.status(404).end();
    res.setHeader('Content-Type', match[1]);
    // الرابط يتغير عندما تتغير الصورة، فيمكن حفظها دائماً
    res.setHeader('Cache-Control', req.query.v === imageVersion(value) ? 'public, max-age=31536000, s-maxage=31536000, immutable' : 'no-cache');
    res.send(Buffer.from(match[2], 'base64'));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/settings', async (req, res) => {
  try {
    const isAdmin = (await getSessionRole(req)) === 'admin';
    res.json(await readSettings(!isAdmin));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// كل ما تحتاجه صفحات المتجر في طلب واحد بدل أربعة
app.get('/api/store', async (req, res) => {
  try {
    const [products, settings, theme, byWilaya] = await Promise.all([
      loadProducts('1=1 AND is_active = 1', []), readSettings(true), readTheme(), readDeliveryPrices()
    ]);
    res.json({ products: products.map(toPublicProduct), settings, theme, byWilaya });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

async function handleSettingsUpdate(req, res) {
  try {
    if (req.body && 'adminCode' in req.body) {
      req.body.adminCode = cleanCode(req.body.adminCode);
      const size = [...req.body.adminCode].length;
      if (size && (size < 3 || size > 30)) return res.status(400).json({ error: 'الكود من 3 إلى 30 حرفاً أو رقماً' });
    }
    const currentRes = await db.execute('SELECT key, value FROM settings');
    const currentSettings = {};
    for (const row of currentRes.rows) currentSettings[row.key] = row.value;
    // نحفظ ما تغيّر فقط، ونسخة من القيم القديمة تذهب إلى سلة المحذوفات
    const asText = (v) => v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    const changed = Object.entries(req.body || {}).map(([k, v]) => [k, asText(v)]).filter(([k, v]) => (currentSettings[k] ?? '') !== v);
    if (!changed.length) return res.json({ success: true });
    await saveToTrash(
      'settings', Date.now().toString(),
      `إعدادات ${new Date().toLocaleString('ar-DZ', { timeZone: 'Africa/Algiers' })}`,
      Object.fromEntries(changed.map(([k]) => [k, currentSettings[k] ?? ''])), req.user
    );
    await runBatch(changed.map(([key, value]) => ({
      sql: `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
            ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
      args: [key, value]
    })));
    await logAction(req.user.username, 'تعديل الإعدادات', 'تم تحديث إعدادات المتجر');
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
}

app.put('/api/settings', authMiddleware, adminMiddleware, handleSettingsUpdate);
app.post('/api/settings', authMiddleware, adminMiddleware, handleSettingsUpdate);

// ============================================================
// 9) THEME
// ============================================================
async function readTheme() {
  const result = await db.execute('SELECT name, color_value FROM theme_colors');
  return Object.fromEntries(result.rows.map(row => [row.name, row.color_value]));
}
app.get('/api/theme', async (req, res) => {
  try { res.json(await readTheme()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/theme', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const theme = req.body || {};
    for (const [name, value] of Object.entries(theme)) {
      if (!['primary', 'primaryDark', 'secondary', 'accent'].includes(name) || !/^#[0-9a-f]{6}$/i.test(value)) {
        return res.status(400).json({ error: 'لون غير صالح' });
      }
    }
    await runBatch(Object.entries(theme).map(([name, value]) => ({
      sql: `INSERT INTO theme_colors (name, color_value, updated_at) VALUES (?, ?, datetime('now'))
            ON CONFLICT(name) DO UPDATE SET color_value = excluded.color_value, updated_at = datetime('now')`,
      args: [name, value]
    })));
    await logAction(req.user.username, 'تعديل الألوان', 'تم تحديث ألوان الموقع');
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 10) DELIVERY
// ============================================================
async function readDeliveryPrices() {
  const result = await db.execute('SELECT * FROM delivery_prices');
  const byWilaya = {};
  for (const row of result.rows) {
    if (!row.wilaya) continue;
    if (!byWilaya[row.wilaya]) byWilaya[row.wilaya] = { home: 0, agency: 0 };
    byWilaya[row.wilaya][row.delivery_type] = row.price;
  }
  return byWilaya;
}
app.get('/api/delivery/all', async (req, res) => {
  try { res.json({ byWilaya: await readDeliveryPrices() }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/delivery/wilaya/:wilaya', async (req, res) => {
  try {
    const wilaya = decodeURIComponent(req.params.wilaya);
    const specRes = await db.execute({ sql: 'SELECT delivery_type, price FROM delivery_prices WHERE wilaya = ?', args: [wilaya] });
    const prices = { home: 0, agency: 0 };
    for (const r of specRes.rows) prices[r.delivery_type] = r.price;
    res.json(prices);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// { changes: { "الجزائر": { home: 400, agency: 300 }, ... } } — كل الولايات المعدّلة دفعة واحدة
app.put('/api/delivery', authMiddleware, async (req, res) => {
  try {
    const known = new Set((await db.execute('SELECT name FROM wilayas')).rows.map(r => r.name));
    const statements = [];
    for (const [wilaya, prices] of Object.entries(req.body?.changes || {})) {
      if (!known.has(wilaya)) return res.status(400).json({ error: `ولاية غير معروفة: ${wilaya}` });
      for (const type of ['home', 'agency']) {
        if (prices?.[type] === undefined) continue;
        const price = Number(prices[type]);
        if (!Number.isFinite(price) || price < 0) return res.status(400).json({ error: `سعر غير صالح لولاية ${wilaya}` });
        statements.push({
          sql: `INSERT INTO delivery_prices (delivery_type, wilaya, price, updated_at) VALUES (?, ?, ?, datetime('now'))
                ON CONFLICT(delivery_type, wilaya) DO UPDATE SET price = excluded.price, updated_at = datetime('now')`,
          args: [type, wilaya, price]
        });
      }
    }
    await runBatch(statements);
    if (statements.length) await logAction(req.user.username, 'تعديل التوصيل', `تم تحديث أسعار التوصيل لـ ${Object.keys(req.body.changes).length} ولاية`);
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 11) WILAYAS & MUNICIPALITIES
// ============================================================
app.get('/api/wilayas', async (req, res) => {
  try { const result = await db.execute('SELECT * FROM wilayas ORDER BY code'); res.json(result.rows); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/wilayas/:id/municipalities', async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const result = await db.execute({ sql: 'SELECT * FROM municipalities WHERE wilaya_id = ? ORDER BY name', args: [id] });
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 12) UPLOAD
// ============================================================
// توقيع يسمح للمتصفح برفع الملف مباشرة إلى Cloudinary: Vercel يرفض أي طلب أكبر من 4.5 ميجا
app.post('/api/upload/sign', authMiddleware, (req, res) => {
  const { cloud_name: cloudName, api_key: apiKey, api_secret: apiSecret } = cloudinary.config();
  if (!cloudName || !apiKey || !apiSecret) return res.status(500).json({ error: 'إعدادات Cloudinary غير مكتملة على السيرفر' });
  const params = { folder: 'babyshop/uploads', timestamp: Math.floor(Date.now() / 1000) };
  res.json({ ...params, cloudName, apiKey, signature: cloudinary.utils.api_sign_request(params, apiSecret) });
});

app.post('/api/upload', authMiddleware, async (req, res) => {
  try {
    const { file, folder } = req.body;
    if (!file) return res.status(400).json({ error: 'لم يتم اختيار ملف' });
    const result = await cloudinary.uploader.upload(file, { folder: folder || 'babyshop/uploads', resource_type: 'auto' });
    res.json({ success: true, url: result.secure_url, public_id: result.public_id, type: result.resource_type });
  } catch (err) { console.error('Upload error:', err); res.status(500).json({ error: err.message }); }
});

// ============================================================
// 13) STATS ✅ صافي الإيرادات (بدون توصيل)
// ============================================================
app.get('/api/stats', authMiddleware, async (req, res) => {
  try {
    const productsCount = await db.execute('SELECT COUNT(*) as c FROM products');
    const ordersCount = await db.execute('SELECT COUNT(*) as c FROM orders');
    const pendingCount = await db.execute("SELECT COUNT(*) as c FROM orders WHERE status = 'pending'");
    // ✅ صافي الإيرادات: استخدام subtotal بدل total (بدون احتساب التوصيل)
    const revenue = await db.execute("SELECT COALESCE(SUM(subtotal), 0) as s FROM orders WHERE status = 'delivered'");
    const last7 = await db.execute(`
      SELECT DATE(created_at) as day, COALESCE(SUM(subtotal), 0) as total FROM orders
      WHERE status = 'delivered' AND created_at >= datetime('now', '-7 days')
      GROUP BY DATE(created_at)`);
    const statusCounts = await db.execute('SELECT status, COUNT(*) as c FROM orders GROUP BY status');
    const topProducts = await db.execute(`
      SELECT oi.product_name, SUM(oi.quantity) as qty, SUM(oi.total_price) as total
      FROM order_items oi INNER JOIN orders o ON o.id = oi.order_id
      WHERE o.status = 'delivered' GROUP BY oi.product_name ORDER BY qty DESC LIMIT 5`);
    res.json({
      totalProducts: Number(productsCount.rows[0].c),
      totalOrders: Number(ordersCount.rows[0].c),
      pendingOrders: Number(pendingCount.rows[0].c),
      totalRevenue: revenue.rows[0].s,
      last7Days: last7.rows,
      statusCounts: statusCounts.rows,
      topProducts: topProducts.rows
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 14) TRASH
// ============================================================
app.get('/api/trash', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { type } = req.query;
    let sql = 'SELECT id, item_type, item_id, item_name, deleted_by_username, deleted_at FROM deleted_items';
    const args = [];
    if (type && type !== 'all') { sql += ' WHERE item_type = ?'; args.push(type); }
    sql += ' ORDER BY deleted_at DESC LIMIT 500';
    const result = await db.execute({ sql, args });
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/trash/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const result = await db.execute({ sql: 'SELECT * FROM deleted_items WHERE id = ?', args: [parseInt(req.params.id)] });
    if (result.rows.length === 0) return res.status(404).json({ error: 'غير موجود' });
    const row = result.rows[0];
    const parsed = { ...row, item_data: JSON.parse(row.item_data) };
    if (parsed.item_type === 'user' && parsed.item_data) delete parsed.item_data.password_hash;
    res.json(parsed);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/trash/:id/restore', authMiddleware, adminMiddleware, async (req, res) => {
  let reservedForRestore = new Map();
  try {
    const id = parseInt(req.params.id);
    const result = await db.execute({ sql: 'SELECT * FROM deleted_items WHERE id = ?', args: [id] });
    if (result.rows.length === 0) return res.status(404).json({ error: 'غير موجود' });
    const row = result.rows[0];
    const data = JSON.parse(row.item_data);

    if (row.item_type === 'product') {
      const insertRes = await db.execute({
        sql: `INSERT INTO products
          (name, slug, category, category_label, gender, price, old_price, badge, badge_type, badge_color, badge_color_name, description, stock_quantity, is_active, is_set)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          data.name, (data.slug || `restored-${Date.now()}`) + '-' + Math.floor(Math.random()*1000),
          data.category, data.categoryLabel, data.gender, data.price, data.oldPrice, data.badge, data.badgeType,
          data.badgeColor || '#feca57', data.badgeColorName || 'أصفر فاتح',
          data.description || '', data.stockQuantity || 0,
          data.isActive !== false ? 1 : 0, data.isSet ? 1 : 0
        ]
      });
      const newProductId = Number(insertRes.lastInsertRowid);
      // النسخ القديمة في السلة لا تحتوي hiddenByStock وكان عددها دائماً 0 بلا معنى
      if (data.hiddenByStock !== undefined) {
        await setProductStock(newProductId, data.stockQuantity ?? null);
        await db.execute({ sql: 'UPDATE products SET hidden_by_stock = ? WHERE id = ?', args: [data.hiddenByStock ? 1 : 0, newProductId] });
      }
      const colorsForSave = (data.colors || []).map(c => ({
        name: c.name, hex: c.hex, comboName: c.comboName || null,
        partLabel: c.partLabel || null, images: c.images || (c.image ? [c.image] : []), imagePoses: c.imagePoses || [],
        comboAvailableAges: c.comboAvailableAges || [], soldAges: c.soldAges || []
      }));
      await saveProductRelations(newProductId, colorsForSave, data.ages || [], data.details || []);
      await db.execute({ sql: 'DELETE FROM deleted_items WHERE id = ?', args: [id] });
      return res.json({ success: true, newId: newProductId, message: 'تم استعادة المنتج ✓' });
    }

    if (row.item_type === 'order') {
      // القطع التي رجعت للمخزون عند الحذف تُخصم من جديد
      if (['pending', 'confirmed'].includes(data.status)) {
        const deducted = (data.items || []).filter(it => it.product_id && Number(it.stock_deducted) > 0);
        reservedForRestore = await reserveStock(deducted.map(it => ({ productId: it.product_id, qty: Number(it.stock_deducted) })));
      }
      const stillReserved = new Set(reservedForRestore.keys());
      let orderNumber = data.order_number || `ORD-${Date.now()}`;
      const dupCheck = await db.execute({ sql: 'SELECT id FROM orders WHERE order_number = ?', args: [orderNumber] });
      if (dupCheck.rows.length > 0) orderNumber = `ORD-${Date.now()}-R`;
      const orderRes = await db.execute({
        sql: `INSERT INTO orders
          (order_number, customer_id, first_name, last_name, phone1, phone2, wilaya, municipality, address,
           delivery_method, delivery_cost, subtotal, discount, coupon_code, total, status, notes, admin_notes, created_at,
           tracking_number, shipping_status, shipping_sent_at, client_ref)
          VALUES (?, (SELECT id FROM customers WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [
          orderNumber, data.customer_id || null, data.first_name, data.last_name, data.phone1, data.phone2,
          data.wilaya, data.municipality, data.address, data.delivery_method || 'home', data.delivery_cost || 0,
          data.subtotal || 0, data.discount || 0, data.coupon_code ?? null, data.total || 0,
          data.status || 'pending', data.notes ?? null, data.admin_notes ?? null,
          data.created_at || new Date().toISOString(),
          data.tracking_number ?? null, data.shipping_status ?? null, data.shipping_sent_at ?? null, data.client_ref ?? null
        ]
      });
      const newOrderId = Number(orderRes.lastInsertRowid);
      reservedForRestore = new Map();
      for (const item of (data.items || [])) {
        await db.execute({
          sql: `INSERT INTO order_items (order_id, product_id, product_name, color_name, color_hex, age_label, quantity, unit_price, total_price, product_image, stock_deducted) VALUES (?, (SELECT id FROM products WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          args: [newOrderId, item.product_id, item.product_name, item.color_name, item.color_hex, item.age_label, item.quantity, item.unit_price, item.total_price, item.product_image,
                 (!['pending', 'confirmed'].includes(data.status) || stillReserved.has(item.product_id)) ? (Number(item.stock_deducted) || 0) : 0]
        });
      }
      // تاريخ الحالات يرجع أيضاً: منه نعرف يوم التسليم في حساب الأرباح
      await runBatch((data.statusHistory || []).map(h => ({
        sql: 'INSERT INTO order_status_history (order_id, status, changed_by_user_id, note, created_at) VALUES (?, ?, ?, ?, ?)',
        args: [newOrderId, h.status, h.changed_by_user_id ?? null, h.note ?? null, h.created_at]
      })));
      await db.execute({ sql: 'DELETE FROM deleted_items WHERE id = ?', args: [id] });
      return res.json({ success: true, newId: newOrderId, message: 'تم استعادة الطلب ✓' });
    }

    if (row.item_type === 'user') {
      const existing = await db.execute({ sql: 'SELECT id FROM users WHERE username = ?', args: [data.username] });
      if (existing.rows.length > 0) return res.status(400).json({ error: 'اسم المستخدم موجود بالفعل' });
      await db.execute({
        sql: `INSERT INTO users (username, email, password_hash, full_name, role, is_active) VALUES (?, ?, ?, ?, ?, ?)`,
        args: [data.username, data.email, data.password_hash, data.full_name, data.role, data.is_active ? 1 : 0]
      });
      await db.execute({ sql: 'DELETE FROM deleted_items WHERE id = ?', args: [id] });
      return res.json({ success: true, message: 'تم استعادة المستخدم ✓' });
    }

    if (row.item_type === 'settings') {
      for (const [key, value] of Object.entries(data)) {
        await db.execute({
          sql: `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
                ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
          args: [key, String(value)]
        });
      }
      await db.execute({ sql: 'DELETE FROM deleted_items WHERE id = ?', args: [id] });
      return res.json({ success: true, message: 'تم استعادة الإعدادات القديمة ✓' });
    }

    res.status(400).json({ error: 'نوع غير مدعوم' });
  } catch (err) {
    if (err instanceof StockError) return res.status(409).json({ error: err.message });
    for (const [productId, qty] of reservedForRestore) await returnStock(productId, qty).catch(() => {});
    console.error('restore error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/trash/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try { await db.execute({ sql: 'DELETE FROM deleted_items WHERE id = ?', args: [parseInt(req.params.id)] }); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/trash', authMiddleware, adminMiddleware, async (req, res) => {
  try { await db.execute('DELETE FROM deleted_items'); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 14.b) ERROR LOGS ✅ جديد
// ============================================================
app.get('/api/error-logs', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { type, search } = req.query;
    let sql = 'SELECT * FROM error_logs';
    const conditions = [];
    const args = [];
    if (type && type !== 'all') {
      conditions.push('error_type = ?');
      args.push(type);
    }
    if (search) {
      conditions.push('(error_message LIKE ? OR endpoint LIKE ?)');
      args.push(`%${search}%`, `%${search}%`);
    }
    if (conditions.length > 0) sql += ' WHERE ' + conditions.join(' AND ');
    sql += ' ORDER BY created_at DESC LIMIT 200';
    const result = await db.execute({ sql, args });
    res.json(result.rows);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get('/api/error-logs/stats', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const totalRes = await db.execute('SELECT COUNT(*) as c FROM error_logs');
    const last24Res = await db.execute("SELECT COUNT(*) as c FROM error_logs WHERE created_at >= datetime('now', '-1 day')");
    const byTypeRes = await db.execute('SELECT error_type, COUNT(*) as c FROM error_logs GROUP BY error_type ORDER BY c DESC');
    res.json({
      total: Number(totalRes.rows[0].c),
      last24h: Number(last24Res.rows[0].c),
      byType: byTypeRes.rows
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/error-logs/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    await db.execute({ sql: 'DELETE FROM error_logs WHERE id = ?', args: [parseInt(req.params.id)] });
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/error-logs', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    await db.execute('DELETE FROM error_logs');
    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 15) BACKUPS
// ============================================================
// يستدعيه Vercel كل ليلة (vercel.json)، ولوحة التحكم عند فتحها احتياطاً. لا يأخذ نسخة إذا وُجدت نسخة حديثة، ولا يكشف شيئاً
app.get('/api/cron/backup', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ok = await maybeAutoBackup();
  res.status(ok ? 200 : 500).json({ ok });
});

app.get('/api/backups', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    await maybeAutoBackup();
    const result = await db.execute('SELECT id, name, description, item_counts, created_by_username, is_auto, created_at FROM backups ORDER BY id DESC');
    res.json(result.rows.map(row => ({ ...row, item_counts: row.item_counts ? JSON.parse(row.item_counts) : null })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/backups', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const result = await createBackup(cleanText(req.body?.name, 120), req.user);
    res.json({ success: true, ...result });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// الملف الذي ينزل على الجهاز لا يحمل المفاتيح السرية
function sendBackupFile(req, res, data, name) {
  if (data.tables) data.tables.settings = data.tables.settings.filter(s => !SECRET_SETTINGS.includes(s.key));
  else for (const key of SECRET_SETTINGS) delete data.settings?.[key];
  let body = Buffer.from(JSON.stringify(data));
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', `attachment; filename="${name}.json"`);
  if (body.length > 3e6 && req.acceptsEncodings('gzip')) { // حدّ Vercel للرد 4.5 ميغا
    body = zlib.gzipSync(body);
    res.setHeader('Content-Encoding', 'gzip');
  }
  res.end(body);
}
app.get('/api/backups/export', authMiddleware, adminMiddleware, async (req, res) => {
  try { sendBackupFile(req, res, await readBackupData(), 'nova-store-backup'); }
  catch (err) { res.status(500).json({ error: err.message }); }
});
app.get('/api/backups/:id(\\d+)/download', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { rows: [backup] } = await db.execute({ sql: 'SELECT data FROM backups WHERE id = ?', args: [Number(req.params.id)] });
    if (!backup) return res.status(404).json({ error: 'غير موجود' });
    sendBackupFile(req, res, JSON.parse(backup.data), `nova-store-backup-${req.params.id}`);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

async function answerRestore(req, res, data, label) {
  try {
    const parts = String(req.query.parts || '').split(',');
    res.json({ success: true, report: await restoreBackup(data, parts, req.user, label) });
  } catch (err) {
    if (err instanceof BackupError) return res.status(400).json({ error: err.message });
    console.error('restore backup error:', err.message);
    await logError(err, { path: req.path, method: req.method, user: req.user }, 'backup');
    res.status(500).json({ error: 'لم تكتمل الاستعادة، ولم يتغير شيء في المتجر. التفاصيل في سجل الأخطاء.' });
  }
}
app.post('/api/backups/:id(\\d+)/restore', authMiddleware, adminMiddleware, async (req, res) => {
  let backup;
  try { backup = (await db.execute({ sql: 'SELECT name, data FROM backups WHERE id = ?', args: [Number(req.params.id)] })).rows[0]; }
  catch (err) { return res.status(500).json({ error: err.message }); }
  if (!backup) return res.status(404).json({ error: 'غير موجود' });
  await answerRestore(req, res, JSON.parse(backup.data), backup.name);
});
app.post('/api/backups/import', authMiddleware, adminMiddleware, (req, res) => answerRestore(req, res, req.body, 'ملف من الجهاز'));

app.delete('/api/backups/:id', authMiddleware, adminMiddleware, async (req, res) => {
  try { await db.execute({ sql: 'DELETE FROM backups WHERE id = ?', args: [parseInt(req.params.id)] }); res.json({ success: true }); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================================================
// 16) SPA Fallback
// ============================================================
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'API endpoint not found' });
  if (req.path.includes('.')) return res.status(404).send('File not found');
  sendHome(req, res);
});

// ============================================================
// 17) Start & Vercel Serverless Export
// ============================================================
// أي خطأ غير متوقع (ملف كبير جداً، JSON تالف...) يعود برسالة مفهومة بدل صفحة HTML
app.use((err, req, res, next) => {
  const tooBig = err.type === 'entity.too.large';
  if (!tooBig) console.error('Unhandled:', err.message);
  res.status(err.status || 500).json({ error: tooBig ? 'الملف كبير جداً' : 'طلب غير صالح' });
});

ensureDB()
  .then(() => { if (!process.env.VERCEL) setTimeout(() => maybeAutoBackup(), 30 * 1000).unref(); })
  .catch((err) => { console.error('❌ Failed to initialize DB:', err.message); });

module.exports = app;

if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`📊 Health check: http://localhost:${PORT}/api/health`);
  });
}
