// ============================================================
// كود مشترك بين الصفحة الرئيسية (index.html) وصفحة المنتج (product.html):
// الإعدادات، المنتجات، بطاقة المنتج، المفضلة، السلة، إتمام الطلب، الفوتر
// ============================================================

// ==================== أدوات ====================
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}
function money(n) { return `${Number(n || 0).toLocaleString('en-US')} د.ج`; }
function byId(id) { return document.getElementById(id); }
function safeColor(value, fallback = '#cccccc') { return /^#[0-9a-f]{3,8}$/i.test(value || '') ? value : fallback; }
function readStorage(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (e) { return fallback; }
}
function writeStorage(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* التخزين ممتلئ أو معطّل */ }
}
function normalizeArabic(text) {
  return String(text || '').replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[\u064B-\u065F]/g, '').replace(/\s+/g, ' ').toLowerCase().trim();
}
function newId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 11); }

function showToast(message, type = 'success') {
  document.querySelector('.toast')?.remove();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'status');
  const icon = { success: 'fa-circle-check', error: 'fa-circle-exclamation' }[type] || 'fa-circle-info';
  toast.innerHTML = `<i class="fa-solid ${icon}"></i><span>${esc(message)}</span>`;
  document.body.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('show'));
  setTimeout(() => { toast.classList.remove('show'); setTimeout(() => toast.remove(), 400); }, type === 'error' ? 5000 : 2800);
}

// ==================== الصور والفيديو ====================
function isVideoUrl(url) { return /^data:video\//i.test(url || '') || /\.(mp4|webm|ogg|mov|avi|mkv|m4v)(\?|#|$)/i.test(url || ''); }
// صور Cloudinary تُطلب بالحجم المناسب فقط، فتفتح الصفحة أسرع على الهاتف
function sized(url, width) {
  return String(url || '').replace(/(res\.cloudinary\.com\/[^/]+\/image\/upload\/)(v\d+\/)/, `$1f_auto,q_auto,c_limit,w_${width}/$2`);
}
function videoPoster(url) {
  return /res\.cloudinary\.com\/[^/]+\/video\/upload\//.test(url)
    ? url.replace('/video/upload/', '/video/upload/so_0,c_limit,w_800/').replace(/\.\w+(\?.*)?$/, '.jpg') : '';
}
function mediaHtml(url, alt, { width = 600, attrs = '', controls = false } = {}) {
  if (!url) return `<div class="media-empty" ${attrs}><i class="fa-regular fa-image"></i></div>`;
  if (isVideoUrl(url)) {
    const poster = videoPoster(url);
    return `<video src="${esc(url)}" ${poster ? `poster="${esc(poster)}"` : ''} ${controls ? 'controls' : 'muted'} playsinline preload="metadata" aria-label="${esc(alt)}" ${attrs}></video>`;
  }
  return `<img src="${esc(sized(url, width))}" alt="${esc(alt)}" onerror="this.style.opacity=0.3" ${attrs}>`;
}
// تبديل الصورة دون فراغ: القديمة تبقى ظاهرة حتى تجهز الجديدة تماماً، ثم تحل محلها مباشرة
const mediaIn = (box) => [...box.querySelectorAll('img, video')];
function swapMedia(box, html, done = () => {}) {
  const turn = box.mediaTurn = (box.mediaTurn || 0) + 1; // إذا ضغط الزبون على عدة ألوان بسرعة، يظهر آخرها فقط
  const next = document.createElement('div');
  next.innerHTML = html;
  const sources = (el) => mediaIn(el).map(m => m.getAttribute('src')).join('\n');
  if (sources(box) && sources(box) === sources(next)) return done(); // نفس الصورة (اختار العمر فقط): لا نلمسها
  const put = () => { if (box.mediaTurn === turn) { box.replaceChildren(...next.childNodes); done(); } };
  if (!mediaIn(box).length) return put();
  Promise.all(mediaIn(next).map(m => {
    const img = m.tagName === 'IMG' ? m : Object.assign(new Image(), { src: m.poster });
    return img.getAttribute('src') ? img.decode().catch(() => {}) : null;
  })).then(put);
}
function clearMedia(box) { box.mediaTurn = (box.mediaTurn || 0) + 1; box.replaceChildren(); }

// تحميل صور الألوان الأخرى مسبقاً بهدوء، فيتبدل اللون لحظة الضغط. لا نفعل ذلك مع إنترنت ضعيف أو وضع توفير البيانات
const warmed = new Map(); // نحتفظ بالصور نفسها حتى لا ينساها المتصفح ويطلبها من جديد
function warmImages(urls, width = 600) {
  const net = navigator.connection;
  if (net?.saveData || /2g/.test(net?.effectiveType || '')) return;
  for (const url of urls) {
    const src = !url ? '' : isVideoUrl(url) ? videoPoster(url) : sized(url, width);
    if (!src || src.startsWith('data:') || warmed.has(src)) continue;
    const img = new Image();
    warmed.set(src, img);
    img.fetchPriority = 'low';
    img.src = src;
  }
}
const pageLoaded = new Promise(resolve => { if (document.readyState === 'complete') resolve(); else window.addEventListener('load', resolve, { once: true }); });

// ==================== الإعدادات والألوان ====================
const DEFAULT_SETTINGS = {
  storeName: 'NOVA STORE', logo: '', phone: '', phones: [], email: '', address: '',
  facebook: '', instagram: '', tiktok: '', whatsapp: '',
  topBarText: 'توصيل لجميع الولايات | الدفع عند الاستلام',
  searchPlaceholder: 'ابحث عن ملابس، أحذية، إكسسوارات...',
  footerCopyright: '', shippingInfo: '', faqInfo: '',
  girlsCard: {}, boysCard: {}, categoryCards: {}
};
let settings = { ...DEFAULT_SETTINGS };

function parseSetting(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback;
  try { return JSON.parse(value) ?? fallback; } catch (e) { return fallback; }
}
async function fetchJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
function useSettings(s) {
  settings = { ...DEFAULT_SETTINGS, ...s };
  ['girlsCard', 'boysCard', 'categoryCards'].forEach(key => { settings[key] = parseSetting(s[key], {}); });
  const phones = parseSetting(s.phones, null) || String(s.phones || '').split(',');
  settings.phones = [].concat(phones).map(p => String(p).trim()).filter(p => p && p !== '0550 00 00 00'); // رقم المثال القديم
  if (!settings.phones.length && settings.phone) settings.phones = [settings.phone];
}

function darkenHex(hex, percent = 15) {
  const num = parseInt(hex.slice(1), 16), amt = Math.round(2.55 * percent);
  return '#' + [16, 8, 0].map(shift => Math.max(0, ((num >> shift) & 0xff) - amt).toString(16).padStart(2, '0')).join('');
}
function applyTheme(theme) {
  const root = document.documentElement.style;
  if (/^#[0-9a-f]{6}$/i.test(theme.primary || '')) {
    root.setProperty('--primary', theme.primary);
    root.setProperty('--primary-dark', darkenHex(theme.primary)); // الداكن يتبع دائماً اللون الذي اختاره الأدمن
  }
  if (/^#[0-9a-f]{6}$/i.test(theme.secondary || '')) root.setProperty('--secondary', theme.secondary);
  if (/^#[0-9a-f]{6}$/i.test(theme.accent || '')) root.setProperty('--accent', theme.accent);
}
applyTheme(readStorage('babyshop_colors', {})); // آخر ألوان معروفة، حتى لا تومض الصفحة بلون آخر

// رابط كامل، أو '' إن لم يضبطه الأدمن. رقم واتساب العادي يتحول إلى رابط wa.me
function externalUrl(value) {
  const url = String(value || '').trim();
  if (!url || url === '#') return '';
  if (/^https?:\/\//i.test(url)) return url;
  return 'https://' + url.replace(/^\/+/, '');
}
// text: رسالة جاهزة تظهر في واتساب قبل الإرسال
function whatsappUrl(value, text = '') {
  const url = whatsappLink(value);
  return text && url.startsWith('https://wa.me/') ? `${url}?text=${encodeURIComponent(text)}` : url;
}
function whatsappLink(value) {
  const digits = String(value || '').replace(/[\s().-]/g, '');
  if (/^(\+|00)?\d{9,15}$/.test(digits)) return 'https://wa.me/' + digits.replace(/^(\+|00)/, '').replace(/^0/, '213');
  return /^\+?\d*$/.test(digits) ? '' : externalUrl(value);
}

function applySettings() {
  const name = settings.storeName || 'NOVA STORE';
  document.querySelector('.top-bar').innerHTML = `<i class="fa-solid fa-truck-fast"></i> ${esc(settings.topBarText)}`;
  const logo = byId('logo');
  const plainLogo = `<i class="fa-solid fa-child-reaching"></i> ${esc(name)}`;
  logo.innerHTML = settings.logo ? `<img class="logo-img" src="${esc(sized(settings.logo, 160))}" alt=""> ${esc(name)}` : plainLogo;
  logo.querySelector('img')?.addEventListener('error', () => { logo.innerHTML = plainLogo; }, { once: true });
  if (settings.searchPlaceholder) byId('searchInput').placeholder = settings.searchPlaceholder;
  renderFooter();
  renderWhatsapp();
}
function renderWhatsapp(text = '') {
  const url = whatsappUrl(settings.whatsapp, text), button = byId('whatsappFloat');
  button.style.display = url ? '' : 'none';
  if (url) button.href = url;
}

function renderFooter() {
  const name = settings.storeName || 'NOVA STORE';
  const social = [
    ['فيسبوك', 'fa-facebook-f', externalUrl(settings.facebook)], ['إنستغرام', 'fa-instagram', externalUrl(settings.instagram)],
    ['تيك توك', 'fa-tiktok', externalUrl(settings.tiktok)], ['واتساب', 'fa-whatsapp', whatsappUrl(settings.whatsapp)]
  ].filter(([, , url]) => url);
  const phoneLinks = settings.phones.map(p => `<p><i class="fa-solid fa-phone"></i> <a href="tel:${esc(p.replace(/[^\d+]/g, ''))}" dir="ltr">${esc(p)}</a></p>`).join('');
  const year = new Date().getFullYear();
  const copyright = (settings.footerCopyright || `© ${name} - جميع الحقوق محفوظة`).replace(/©\s*(20\d\d)?/, `© ${year} `);
  const contactUrl = whatsappUrl(settings.whatsapp) || (settings.phones[0] ? 'tel:' + settings.phones[0].replace(/[^\d+]/g, '') : '');
  const contact = [
    settings.address && `<p><i class="fa-solid fa-location-dot"></i> ${esc(settings.address)}</p>`,
    phoneLinks,
    settings.email && `<p><i class="fa-solid fa-envelope"></i> <a href="mailto:${esc(settings.email)}">${esc(settings.email)}</a></p>`
  ].filter(Boolean).join('');
  byId('siteFooter').innerHTML = `
    <div class="footer-inner">
      <div class="footer-col">
        <h4>${esc(name)}</h4>
        <p>وجهتك لملابس وأحذية الأطفال في الجزائر. جودة عالية، أسعار منافسة، وتوصيل إلى باب منزلك.</p>
        ${social.length ? `<div class="social-links">${social.map(([label, icon, url]) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" aria-label="${label}"><i class="fa-brands ${icon}"></i></a>`).join('')}</div>` : ''}
      </div>
      <div class="footer-col">
        <h4>روابط سريعة</h4>
        <ul>
          <li><a href="/">الرئيسية</a></li>
          <li><a href="/#productsSection">المنتجات</a></li>
          ${CATEGORY_KEYS.filter(hasProducts).length > 1 ? '<li><a href="/#categoriesSection">التصنيفات</a></li>' : ''}
          <li><a href="#" onclick="event.preventDefault(); openCart();">سلة التسوق</a></li>
        </ul>
      </div>
      <div class="footer-col">
        <h4>خدمة العملاء</h4>
        <ul>
          <li><a href="#" onclick="event.preventDefault(); openInfo('shipping');">الشحن والتوصيل</a></li>
          ${settings.faqInfo ? `<li><a href="#" onclick="event.preventDefault(); openInfo('faq');">الأسئلة الشائعة</a></li>` : ''}
          ${contactUrl ? `<li><a href="${esc(contactUrl)}" ${contactUrl.startsWith('http') ? 'target="_blank" rel="noopener noreferrer"' : ''}>اتصل بنا</a></li>` : ''}
        </ul>
      </div>
      ${contact ? `<div class="footer-col"><h4>تواصل معنا</h4>${contact}</div>` : ''}
    </div>
    <div class="footer-bottom">${esc(copyright)} <i class="fa-solid fa-heart" style="color: var(--primary);"></i></div>`;
}

// ==================== المنتجات ====================
let products = [];
let productsLoaded = false; // false = لم نستطع التحميل، فلا نلمس السلة المحفوظة

const NO_COLOR = 'كما في الصورة'; // قطعة بلون واحد لم يحدد الأدمن اسمه: لا نعرض للزبون خيار لون
// خيارات المنتج: ألوان عادية، أو أطقم (كل طقم له قطع وصور وأعمار)
function normalizeProduct(p) {
  const ages = p.ages || [];
  if (p.isSet && p.combos?.length) {
    p.colors = p.combos.map(c => ({
      name: c.name, label: c.name, images: (c.images || []).filter(Boolean),
      parts: (c.parts || []).map(pt => ({ name: pt.label || 'قطعة', colorName: pt.name || '', hex: safeColor(pt.hex) })),
      ages: c.availableAges?.length ? c.availableAges : ages
    }));
  } else {
    p.isSet = false;
    p.colors = (p.colors || []).map(c => ({ name: c.name, label: c.name === NO_COLOR ? '' : c.name, hex: safeColor(c.hex), images: (c.images || []).filter(Boolean), ages: ages.filter(a => !(c.soldAges || []).includes(a)) }))
      .filter(c => c.ages.length || !ages.length); // لون انتهت كل أعماره لا يظهر
  }
  p.ages = ages;
  return p;
}
function useProducts(list) {
  products = list.map(normalizeProduct).filter(p => p.colors.length);
  productsLoaded = true;
}
async function loadProducts() {
  try { useProducts(await fetchJSON('/api/products')); }
  catch (e) { console.warn('products:', e); productsLoaded = false; }
}
function findProduct(id) { return products.find(p => p.id === id); }
function coverOf(option) { const imgs = option?.images || []; return imgs.find(u => !isVideoUrl(u)) || imgs[0] || ''; }
function swatchBackground(option) {
  const hexes = option.parts ? option.parts.map(pt => pt.hex) : [option.hex];
  if (hexes.length === 1) return hexes[0];
  if (hexes.length === 2) return `linear-gradient(135deg, ${hexes[0]} 50%, ${hexes[1]} 50%)`;
  const step = 360 / hexes.length;
  return `conic-gradient(${hexes.map((h, i) => `${h} ${i * step}deg ${(i + 1) * step}deg`).join(', ')})`;
}
function badgeHtml(p, cls) {
  if (!p.badge) return '';
  const bg = safeColor(p.badgeColor, '#feca57').slice(0, 7).padEnd(7, '0');
  const n = parseInt(bg.slice(1), 16);
  const light = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 140;
  return `<span class="${cls}" style="background:${bg};color:${light ? '#2d3436' : '#fff'};">${esc(p.badge)}</span>`;
}
function matchesFilter(p, filter) {
  if (filter === 'all') return true;
  if (filter === 'girls' || filter === 'boys') return p.gender === filter || p.gender === 'both';
  return p.category === filter;
}

// التصنيفات التي لها بطاقة في الصفحة الرئيسية. القسم الذي لا منتجات فيه يختفي وحده
const CATEGORY_KEYS = ['winter', 'summer', 'shoes', 'accessories', 'babies'];
function hasProducts(filter) { return products.some(p => matchesFilter(p, filter)); }

// ==================== بطاقة المنتج ====================
// الزبون يختار عمر طفله بنفسه. نختار بدلاً منه فقط عندما لا يوجد إلا عمر واحد
function keepAge(option, age) { return option.ages.includes(age) ? age : option.ages.length === 1 ? option.ages[0] : ''; }
function ageMissing(option, age) { return option.ages.length > 0 && !option.ages.includes(age); }
const ASK_AGE = 'اختر عمر طفلك أولاً';

const cardChoice = {}; // ما اختاره الزبون على كل بطاقة: { [productId]: { color, age } }
function choiceOf(p) {
  if (!cardChoice[p.id]) cardChoice[p.id] = { color: 0, age: keepAge(p.colors[0], '') };
  return cardChoice[p.id];
}
function cardOptionsHtml(p) {
  const pick = choiceOf(p), option = p.colors[pick.color];
  return `
    <div class="color-swatches" ${p.colors.length === 1 && !option.label ? 'style="display:none;"' : ''}>${p.colors.map((c, i) => `<button type="button" class="swatch ${i === pick.color ? 'active' : ''}" style="background:${swatchBackground(c)};" title="${esc(c.name)}" aria-label="${esc(c.name)}" onclick="event.stopPropagation(); pickCardColor(${p.id}, ${i})"></button>`).join('')}</div>
    <div class="age-tags">${option.ages.map((a, i) => `<button type="button" class="age-tag ${a === pick.age ? 'active' : ''}" onclick="event.stopPropagation(); pickCardAge(${p.id}, ${i})">${esc(a)}</button>`).join('')}</div>`;
}
function renderProductCard(p) {
  const pick = choiceOf(p), fav = isWishlisted(p.id);
  return `
    <article class="product-card" data-id="${p.id}">
      ${badgeHtml(p, 'product-badge')}
      <div class="product-image" onclick="viewProduct(${p.id})">
        <div class="card-media">${mediaHtml(coverOf(p.colors[pick.color]), p.name, { attrs: 'loading="lazy"' })}</div>
        <div class="product-actions">
          <button type="button" title="أضف إلى السلة" aria-label="أضف إلى السلة" onclick="event.stopPropagation(); addCardToCart(${p.id})"><i class="fa-solid fa-cart-plus"></i></button>
          <button type="button" title="عرض المنتج" aria-label="عرض المنتج" onclick="event.stopPropagation(); viewProduct(${p.id})"><i class="fa-regular fa-eye"></i></button>
          <button type="button" class="${fav ? 'wishlisted' : ''}" data-fav="${p.id}" title="المفضلة" aria-label="المفضلة" onclick="event.stopPropagation(); toggleWishlist(${p.id})"><i class="${fav ? 'fa-solid' : 'fa-regular'} fa-heart"></i></button>
        </div>
      </div>
      <div class="product-info" onclick="viewProduct(${p.id})">
        <span class="category-label">${esc(p.categoryLabel)}</span>
        <h3><a href="/product/${p.id}" onclick="event.stopPropagation()">${esc(p.name)}</a></h3>
        <div class="price"><span class="current">${money(p.price)}</span>${p.oldPrice > p.price ? `<span class="old">${money(p.oldPrice)}</span>` : ''}</div>
        <div class="card-options">${cardOptionsHtml(p)}</div>
      </div>
    </article>`;
}
// البطاقات الظاهرة على الشاشة فقط
const cardWatcher = new IntersectionObserver(entries => entries.forEach(({ isIntersecting, target }) => {
  if (!isIntersecting) return;
  cardWatcher.unobserve(target);
  const p = findProduct(Number(target.dataset.id));
  if (p) pageLoaded.then(() => warmImages(p.colors.slice(0, 8).map(coverOf)));
}));
function watchCards(root) { root.querySelectorAll('.product-card').forEach(card => { if (card.querySelector('.swatch:nth-child(2)')) cardWatcher.observe(card); }); }
function refreshCard(p) {
  document.querySelectorAll(`.product-card[data-id="${p.id}"]`).forEach(card => {
    card.querySelector('.card-options').innerHTML = cardOptionsHtml(p);
    swapMedia(card.querySelector('.card-media'), mediaHtml(coverOf(p.colors[choiceOf(p).color]), p.name));
  });
}
function pickCardColor(id, index) {
  const p = findProduct(id), pick = choiceOf(p);
  pick.color = index;
  pick.age = keepAge(p.colors[index], pick.age);
  refreshCard(p);
}
function pickCardAge(id, index) {
  const p = findProduct(id), pick = choiceOf(p);
  pick.age = p.colors[pick.color].ages[index];
  refreshCard(p);
}
// يلفت النظر إلى أزرار العمر ويُظهرها إذا كانت خارج الشاشة
function askForAge(box) {
  const r = box.getBoundingClientRect();
  if (r.top < 130 || r.bottom > window.innerHeight - 100) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
  box.classList.remove('ask');
  void box.offsetWidth; // يعيد الحركة إذا ضغط مرة ثانية
  box.classList.add('ask');
}
function viewProduct(id) { window.location.href = `/product/${id}`; }
function addCardToCart(id) {
  const p = findProduct(id);
  if (!p) return;
  const pick = choiceOf(p);
  if (ageMissing(p.colors[pick.color], pick.age)) {
    document.querySelectorAll(`.product-card[data-id="${id}"] .age-tags`).forEach(askForAge);
    return showToast(ASK_AGE, 'info');
  }
  addToCart(p, pick.color, pick.age, 1);
  openCart();
}

// ==================== المفضلة ====================
let wishlist = [].concat(readStorage('babyshop_wishlist', [])).map(Number).filter(Boolean);
function isWishlisted(id) { return wishlist.includes(Number(id)); }
function updateWishlistBadge() {
  const badge = byId('wishlistCount');
  badge.textContent = wishlist.length;
  badge.style.display = wishlist.length ? 'flex' : 'none';
}
function toggleWishlist(id) {
  const fav = !isWishlisted(id);
  wishlist = fav ? [...wishlist, id] : wishlist.filter(x => x !== id);
  writeStorage('babyshop_wishlist', wishlist);
  updateWishlistBadge();
  document.querySelectorAll(`[data-fav="${id}"]`).forEach(btn => {
    btn.classList.toggle('wishlisted', fav);
    btn.querySelector('i').className = `${fav ? 'fa-solid' : 'fa-regular'} fa-heart`;
  });
  showToast(fav ? 'تمت الإضافة إلى المفضلة ❤️' : 'تم الحذف من المفضلة', fav ? 'success' : 'info');
  if (window.onWishlistChange) window.onWishlistChange();
}

// ==================== الأجزاء المشتركة في الصفحة ====================
document.body.insertAdjacentHTML('beforeend', `
  <a class="whatsapp-float" id="whatsappFloat" style="display:none;" target="_blank" rel="noopener noreferrer" aria-label="راسلنا على واتساب" title="راسلنا على واتساب"><i class="fa-brands fa-whatsapp"></i></a>
  <button class="back-to-top" id="backToTop" aria-label="العودة للأعلى"><i class="fa-solid fa-arrow-up"></i></button>

  <div class="cart-overlay" id="cartOverlay"></div>
  <aside class="cart-sidebar" id="cartSidebar" aria-label="سلة التسوق">
    <div class="cart-header">
      <h3><i class="fa-solid fa-bag-shopping"></i> سلة التسوق <span id="cartHeaderCount">(0)</span></h3>
      <button class="cart-close" id="cartClose" aria-label="إغلاق السلة"><i class="fa-solid fa-xmark"></i></button>
    </div>
    <div class="cart-body" id="cartBody"></div>
    <div class="cart-footer" id="cartFooter" style="display:none;">
      <div class="cart-subtotal"><span>المجموع الفرعي:</span><strong id="cartSubtotal"></strong></div>
      <button class="cart-checkout-btn" id="cartCheckout"><i class="fa-solid fa-credit-card"></i> متابعة الطلب</button>
      <button class="cart-clear-btn" id="cartClear"><i class="fa-solid fa-trash"></i> تفريغ السلة</button>
    </div>
  </aside>

  <div class="edit-modal" id="editModal" role="dialog" aria-modal="true">
    <div class="edit-content">
      <button class="modal-close" onclick="closeEditModal()" aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button>
      <div id="editModalMedia" class="edit-media"></div>
      <h3 id="editModalTitle"></h3>
      <div class="edit-price" id="editModalPrice"></div>
      <div class="edit-section"><label><i class="fa-solid fa-palette"></i> <span id="editModalColorLabel"></span></label><div id="editModalColors" class="color-swatches"></div></div>
      <div class="edit-section"><label><i class="fa-solid fa-child"></i> العمر:</label><div id="editModalAges" class="age-tags"></div></div>
      <div class="edit-buttons">
        <button class="btn-save" onclick="saveEdit()"><i class="fa-solid fa-check"></i> حفظ التعديلات</button>
        <button class="btn-cancel" onclick="closeEditModal()">إلغاء</button>
      </div>
    </div>
  </div>

  <div class="checkout-modal" id="checkoutModal" role="dialog" aria-modal="true">
    <div class="checkout-content">
      <div class="checkout-header">
        <h3><i class="fa-solid fa-clipboard-check"></i> إتمام الطلب</h3>
        <button class="modal-close" onclick="closeCheckout()" style="position:static;" aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button>
      </div>
      <div class="checkout-body">
        <form id="checkoutForm" onsubmit="event.preventDefault(); submitOrder();">
          <div class="form-row">
            <div class="form-group"><label for="checkoutFirstName">الاسم <span class="required">*</span></label><input type="text" id="checkoutFirstName" required maxlength="60" autocomplete="given-name" placeholder="الاسم"></div>
            <div class="form-group"><label for="checkoutLastName">اللقب <span class="required">*</span></label><input type="text" id="checkoutLastName" required maxlength="60" autocomplete="family-name" placeholder="اللقب"></div>
          </div>
          <div class="form-row">
            <div class="form-group"><label for="checkoutPhone1">رقم الهاتف <span class="required">*</span></label><input type="tel" id="checkoutPhone1" required dir="ltr" autocomplete="tel" placeholder="05XXXXXXXX"></div>
            <div class="form-group"><label for="checkoutPhone2">رقم هاتف ثانٍ</label><input type="tel" id="checkoutPhone2" dir="ltr" placeholder="اختياري"></div>
          </div>
          <div class="form-group"><label for="checkoutWilaya">الولاية <span class="required">*</span></label><select id="checkoutWilaya" required><option value="">-- اختر الولاية --</option></select></div>
          <div class="form-group">
            <label><i class="fa-solid fa-truck-fast"></i> طريقة التوصيل</label>
            <p class="delivery-hint" id="deliveryHint"></p>
            <div class="delivery-options" id="deliveryOptions">
              ${[['home', 'fa-house', 'توصيل إلى المنزل'], ['agency', 'fa-store', 'استلام من الوكالة']].map(([type, icon, label]) => `
              <label class="delivery-option" data-option="${type}"><input type="radio" name="delivery" value="${type}"><div class="delivery-info"><i class="fa-solid ${icon}"></i><div><strong>${label}</strong><span data-price></span></div></div></label>`).join('')}
            </div>
          </div>
          <div class="form-group"><label for="checkoutMunicipality">البلدية <span class="required">*</span></label><select id="checkoutMunicipality" required disabled></select></div>
          <div class="form-group"><label for="checkoutAddress">العنوان الكامل <span class="required">*</span></label><textarea id="checkoutAddress" required maxlength="300" placeholder="الحي، الشارع، رقم المنزل..."></textarea></div>
          <div class="order-summary">
            <h4><i class="fa-solid fa-receipt"></i> ملخص الطلب</h4>
            <div id="checkoutItems"></div>
            <p class="delivery-hint" id="cartKeptHint"></p>
            <div class="summary-row"><span>عدد القطع:</span><span id="summaryItemsCount"></span></div>
            <div class="summary-row"><span>المجموع الفرعي:</span><span id="summarySubtotal"></span></div>
            <div class="summary-row"><span>التوصيل:</span><span id="summaryDelivery"></span></div>
            <div class="summary-row total"><span>الإجمالي:</span><span id="summaryTotal"></span></div>
          </div>
        </form>
      </div>
      <div class="checkout-footer">
        <div class="checkout-error" id="checkoutError" role="alert"></div>
        <button class="btn-confirm-order" id="btnConfirmOrder" onclick="submitOrder()"></button>
      </div>
    </div>
  </div>

  <div class="info-modal" id="infoModal" role="dialog" aria-modal="true"><div class="info-box"><button class="modal-close" onclick="closeInfo()" aria-label="إغلاق"><i class="fa-solid fa-xmark"></i></button><div id="infoBody"></div></div></div>
`);

function lockScroll() {
  const open = document.querySelector('.cart-sidebar.open, .edit-modal.show, .checkout-modal.show, .info-modal.show, .lightbox.show');
  document.body.style.overflow = open ? 'hidden' : '';
}
function openInfo(kind) {
  const text = (value) => value ? `<p class="info-text">${esc(value).replace(/\n/g, '<br>')}</p>` : '';
  if (kind === 'faq') byId('infoBody').innerHTML = `<h3><i class="fa-solid fa-circle-question"></i> الأسئلة الشائعة</h3>${text(settings.faqInfo)}`;
  if (kind === 'shipping') {
    const price = (n) => n > 0 ? money(n) : '—';
    const rows = WILAYAS.filter(w => deliveryOf(w).home > 0 || deliveryOf(w).agency > 0)
      .map(w => `<tr><td>${esc(w)}</td><td>${price(deliveryOf(w).home)}</td><td>${price(deliveryOf(w).agency)}</td></tr>`).join('');
    byId('infoBody').innerHTML = `<h3><i class="fa-solid fa-truck-fast"></i> الشحن والتوصيل</h3>
      ${text(settings.shippingInfo) || '<p class="info-text">الدفع عند الاستلام. نتصل بك لتأكيد الطلب قبل إرساله.</p>'}
      ${rows ? `<table class="info-table"><thead><tr><th>الولاية</th><th>إلى المنزل</th><th>من الوكالة</th></tr></thead><tbody>${rows}</tbody></table>` : ''}`;
  }
  byId('infoModal').classList.add('show');
  lockScroll();
}
function closeInfo() { byId('infoModal').classList.remove('show'); lockScroll(); }
byId('infoModal').addEventListener('click', (e) => { if (e.target.id === 'infoModal') closeInfo(); });

// ==================== السلة ====================
// العنصر: { itemId, productId, colorIndex, colorName, age, qty, price }
let directItem = null; // منتج "اطلب الآن": يُطلب وحده دون المرور بالسلة
let cart = [].concat(readStorage('babyshop_cart', [])).filter(it => it && it.itemId && it.productId && it.qty > 0);

function saveCart() { writeStorage('babyshop_cart', cart); }
// يطابق السلة المحفوظة مع المنتجات الحالية: يحذف ما لم يعد متوفراً ويحدّث الأسعار
function syncCart() {
  if (!productsLoaded) return;
  let removed = 0, repriced = 0;
  const stillValid = (item) => {
    const p = findProduct(item.productId);
    if (!p) return false;
    if (item.colorName && p.colors[item.colorIndex]?.name !== item.colorName) item.colorIndex = p.colors.findIndex(c => c.name === item.colorName);
    const option = p.colors[item.colorIndex];
    if (!option || (option.ages.length && !option.ages.includes(item.age))) return false;
    item.colorName = option.name;
    if (item.price !== p.price) { item.price = p.price; repriced++; }
    return true;
  };
  cart = cart.filter(item => stillValid(item) || (removed++, false));
  saveCart();
  renderCart();
  // نموذج الطلب مفتوح: يجب أن يعرض نفس البيانات الجديدة
  if (directItem && !stillValid(directItem)) directItem = { ...directItem, qty: 0 };
  if (byId('checkoutModal').classList.contains('show')) { if (checkoutItems().length) updateCheckout(); else closeCheckout(); }
  if (removed) showToast('حُذف من سلتك منتج لم يعد متوفراً', 'info');
  else if (repriced) showToast('تغيّر سعر منتج في سلتك وتم تحديثه', 'info');
}
function countOf(items) { return items.reduce((sum, it) => sum + it.qty, 0); }
function subtotalOf(items) { return items.reduce((sum, it) => sum + it.price * it.qty, 0); }
function cartCount() { return countOf(cart); }
function cartSubtotal() { return subtotalOf(cart); }

function addToCart(p, colorIndex, age, qty) {
  const same = cart.find(it => it.productId === p.id && it.colorIndex === colorIndex && it.age === age);
  if (same) same.qty += qty;
  else cart.push({ itemId: newId(), productId: p.id, colorIndex, colorName: p.colors[colorIndex].name, age, qty, price: p.price });
  saveCart();
  renderCart();
}
function renderCart() {
  byId('cartCount').textContent = cartCount();
  byId('cartHeaderCount').textContent = `(${cartCount()})`;
  const lines = cart.map(item => ({ item, p: findProduct(item.productId) })).filter(l => l.p);
  byId('cartFooter').style.display = lines.length ? 'block' : 'none';
  if (!lines.length && cart.length) { byId('cartBody').innerHTML = productsLoaded ? '' : loadErrorHtml(); return; }
  if (!lines.length) {
    byId('cartBody').innerHTML = `<div class="cart-empty"><i class="fa-solid fa-basket-shopping"></i><h4>سلتك فارغة</h4><p>تصفح متجرنا واختر ما يناسب طفلك.</p></div>`;
    return;
  }
  byId('cartBody').innerHTML = lines.map(({ item, p }) => {
    const option = p.colors[item.colorIndex], id = esc(item.itemId);
    const parts = option.parts ? option.parts.map(pt => `<span class="variant-tag"><i class="variant-dot" style="background:${pt.hex}"></i>${esc(pt.name)}: ${esc(pt.colorName)}</span>`).join('') : '';
    return `<div class="cart-item" onclick="openEditModal('${id}')">
      ${mediaHtml(coverOf(option), p.name, { width: 200 })}
      <div class="cart-item-info">
        <h4>${esc(p.name)}</h4>
        <div class="cart-item-variants">${option.label ? `<span class="variant-tag">${option.parts ? '' : `<i class="variant-dot" style="background:${option.hex}"></i>`}${esc(option.label)}</span>` : ''}${parts}${item.age ? `<span class="variant-tag">${esc(item.age)}</span>` : ''}</div>
        <div class="cart-item-price">${money(item.price * item.qty)}</div>
        <div class="cart-item-actions" onclick="event.stopPropagation();">
          <div class="qty-control"><button aria-label="إنقاص" onclick="updateQty('${id}', -1)">−</button><span>${item.qty}</span><button aria-label="زيادة" onclick="updateQty('${id}', 1)">+</button></div>
          <button class="item-action-btn edit-item-btn" title="تعديل" aria-label="تعديل" onclick="openEditModal('${id}')"><i class="fa-solid fa-pen"></i></button>
          <button class="item-action-btn delete-item-btn" title="حذف" aria-label="حذف" onclick="removeFromCart('${id}')"><i class="fa-solid fa-trash"></i></button>
        </div>
      </div>
    </div>`;
  }).join('');
  byId('cartSubtotal').textContent = money(cartSubtotal());
}
function updateQty(itemId, delta) {
  const item = cart.find(it => it.itemId === itemId);
  if (!item) return;
  item.qty = Math.max(1, item.qty + delta);
  saveCart(); renderCart();
}
function removeFromCart(itemId) {
  cart = cart.filter(it => it.itemId !== itemId);
  saveCart(); renderCart();
  showToast('تم حذف المنتج من السلة', 'info');
}
function openCart() { byId('cartSidebar').classList.add('open'); byId('cartOverlay').classList.add('show'); lockScroll(); }
function closeCart() { byId('cartSidebar').classList.remove('open'); byId('cartOverlay').classList.remove('show'); lockScroll(); }
byId('cartToggle').addEventListener('click', (e) => { e.preventDefault(); openCart(); });
byId('cartClose').addEventListener('click', closeCart);
byId('cartOverlay').addEventListener('click', closeCart);
byId('cartClear').addEventListener('click', () => {
  if (!confirm('هل تريد تفريغ السلة بالكامل؟')) return;
  cart = [];
  saveCart(); renderCart();
  showToast('تم تفريغ السلة', 'info');
});
byId('cartCheckout').addEventListener('click', () => { closeCart(); openCheckout(); });

// ==================== تعديل منتج في السلة ====================
let editing = null; // { itemId, color, age }
function openEditModal(itemId) {
  const item = cart.find(it => it.itemId === itemId);
  if (!item) return;
  editing = { itemId, color: item.colorIndex, age: item.age };
  clearMedia(byId('editModalMedia'));
  renderEditModal();
  byId('editModal').classList.add('show');
  lockScroll();
}
function renderEditModal() {
  const p = findProduct(cart.find(it => it.itemId === editing.itemId).productId);
  const option = p.colors[editing.color];
  swapMedia(byId('editModalMedia'), mediaHtml(coverOf(option), p.name, { attrs: 'class="edit-product-image"' }));
  byId('editModalTitle').textContent = p.name;
  byId('editModalPrice').textContent = money(p.price);
  byId('editModalColorLabel').textContent = `${p.isSet ? 'الطقم' : 'اللون'}: ${option.name}`;
  byId('editModalColors').closest('.edit-section').style.display = p.colors.length === 1 && !option.label ? 'none' : '';
  byId('editModalColors').innerHTML = p.colors.map((c, i) => `<button type="button" class="swatch ${i === editing.color ? 'active' : ''}" style="background:${swatchBackground(c)};" title="${esc(c.name)}" aria-label="${esc(c.name)}" onclick="pickEditColor(${i})"></button>`).join('');
  byId('editModalAges').innerHTML = p.ages.map((a, i) => option.ages.includes(a)
    ? `<button type="button" class="age-tag ${a === editing.age ? 'active' : ''}" onclick="pickEditAge(${i})">${esc(a)}</button>`
    : `<button type="button" class="age-tag" disabled title="غير متوفر">${esc(a)}</button>`).join('');
}
function pickEditColor(index) {
  const p = findProduct(cart.find(it => it.itemId === editing.itemId).productId);
  editing.color = index;
  editing.age = keepAge(p.colors[index], editing.age);
  renderEditModal();
}
function pickEditAge(index) {
  editing.age = findProduct(cart.find(it => it.itemId === editing.itemId).productId).ages[index];
  renderEditModal();
}
function saveEdit() {
  const item = cart.find(it => it.itemId === editing.itemId);
  if (ageMissing(findProduct(item.productId).colors[editing.color], editing.age)) { askForAge(byId('editModalAges')); return showToast(ASK_AGE, 'info'); }
  const same = cart.find(it => it !== item && it.productId === item.productId && it.colorIndex === editing.color && it.age === editing.age);
  if (same) { same.qty += item.qty; cart = cart.filter(it => it !== item); }
  else { item.colorIndex = editing.color; item.colorName = findProduct(item.productId).colors[editing.color].name; item.age = editing.age; }
  saveCart(); renderCart(); closeEditModal();
  showToast('تم حفظ التعديلات ✓');
}
function closeEditModal() { byId('editModal').classList.remove('show'); editing = null; lockScroll(); }
byId('editModal').addEventListener('click', (e) => { if (e.target.id === 'editModal') closeEditModal(); });

// ==================== الولايات والتوصيل ====================
// لكل ولاية: [البلديات التي توجد بها وكالة لشركة التوصيل، كل البلديات (للتوصيل إلى المنزل)]
// أسماء الولايات تطابق قاعدة البيانات، وأسماء البلديات تطابق قائمة شركة التوصيل: لا تغيّر كتابتها حتى لا يُرفض إرسال الطلب إلى Ecotrack
const COMMUNES = {
  'أدرار': ['أدرار', 'أدرار|اقبلي|السبع|إن زغمير|أولاد أحمد تيمي|أولف|بودة|تامست|تامنطيط|تسابيت|تيت|تيمقتن|رقان|زاوية كنتة|سالي|فنوغيل'],
  'الشلف': ['الشلف|تنس', 'أبو الحسن|الأبيض مجاجة|الحجاج|الزبوجة|الشطية|الشلف|الصبحة|الظهرة|الكريمية|المرسى|الهرانفة|أم الدروع|أولاد بن عبد القادر|أولاد عباس|أولاد فارس|بريرة|بنايرية|بني بوعتاب|بني حواء|بني راشد|بوزغاية|بوقادير|تاجنة|تاوقريت|تلعصة|تنس|حرشون|سنجاس|سيدي عبد الرحمن|سيدي عكاشة|عين مران|مصدق|وادي الفضة|وادي سلي|وادي قوسين'],
  'الأغواط': ['الأغواط|أفلو', 'أفلو|الأغواط|البيضاء|الحاج مشري|الحويطة|الخنق|العسافية|الغيشة|بريدة|بن ناصر بن شهرة|تاجرونة|تاجموت|تاويالة|حاسي الدلاعة|حاسي الرمل|سبقاق|سيدي بوزيد|سيدي مخلوف|عين سيدي علي|عين ماضي|قصر الحيران|قلتة سيدي سعد|وادي مرة|وادي مزي'],
  'أم البواقي': ['أم البواقي|عين البيضاء|عين فكرون|عين مليلة', 'البلالة|الجازية|الحرملية|الرحية|الزرق|الضلعة|العامرية|الفجوج بوغرارة سعودي|أم البواقي|أولاد حملة|أولاد زواي|أولاد قاسم|بئر الشهداء|بحير الشرقي|بريش|سوق نعمان|سيقوس|عين البيضاء|عين الديس|عين الزيتون|عين ببوش|عين فكرون|عين كرشة|عين مليلة|فكيرينة|قصر الصباحي|مسكيانة|هنشير تومغني|وادي نيني'],
  'باتنة': ['باتنة|بريكة', 'أريس|إشمول|الجزار|الحاسي|الرحبات|الشمرة|القصبات|القيقبة|المعذر|إمدوكل|أولاد سلام|أولاد سي سليمان|أولاد عمار|أولاد عوف|أولاد فاضل|إينوغيسن|باتنة|بريكة|بني فضالة الحقانية|بوزينة|بولهيلات|بومقر|بومية|بيطام|تازولت|تاكسلانت|تالخمت|تغرغار|تكوت|تيغانمين|تيلاطو|تيمقاد|ثنية العابد|جرمة|حيدوسة|رأس العيون|زانة البيضاء|سريانة|سفيان|سقانة|شير|عزيل عبد القادر|عين التوتة|عين جاسر|عين ياقوت|عيون العصافير|غسيرة|فسديس|فم الطوب|قصر بلزمة|لارباع|لازرو|لمسان|مروانة|معافة|منعة|نقاوس|وادي الشعبة|وادي الطاقة|وادي الماء'],
  'بجاية': ['بجاية|القصر|خراطة', 'أدكار|اغرم|إغيل علي|أقبو|أكفادو|الفلاي|القصر|أمالو|أميزور|أوزلاقن|أوقاس|أيت إسماعيل|أيت رزين|بجاية|برباشة|بني جليل|بني كسيلة|بني معوش|بني مليكش|بو جليل|بوحمزة|بوخليفة|تازمالت|تاسكريوت|تالة حمزة|تامريجت|تامقرة|تاوريرت إغيل|توجة|تيزي نبربر|تيشي|تيفرة|تيمزريت|تينبدار|خراطة|درقينة|ذراع القايد|سمعون|سوق اوفلا|سوق لإثنين|سيدي عياد|سيدي عيش|شلاطة|شميني|صدوق|طيبان|فرعون|فناية الماثن|كنديرة|مالبو|مسيسنة|وادي غير'],
  'بسكرة': ['بسكرة', 'الحاجب|الحوش|الغروس|الفيض|القنطرة|المزيرعة|الوطاية|أورلال|أوماش|برانيس|برج بن عزوز|بسكرة|بوشقرون|جمورة|خنقة سيدي ناجي|زريبة الوادي|سيدي عقبة|شتمة|طولقة|عين الناقة|عين زعطوط|فوغالة|ليشانة|ليوة|مخادمة|مشونش|مليلي'],
  'بشار': ['بشار', 'العبادلة|القنادسة|المريجة|بشار|بني ونيف|بوكايس|تاغيت|عرق فراج|لحمر|مشرع هواري بومدين|موغل'],
  'البليدة': ['البليدة|بني مراد|بوفاريك|بوعينان|موزاية|أولاد يعيش', 'الأربعاء|البليدة|الشبلي|الشريعة|الشفة|الصومعة|العفرون|اولاد سلامة|أولاد يعيش|بن خليل|بني تامو|بني مراد|بوعرفة|بوعينان|بوفاريك|بوقرة|جبابرة|حمام ملوان|صوحان|عين الرمانة|قرواو|مفتاح|موزاية|وادي العلايق|وادي جر'],
  'البويرة': ['البويرة|الأخضرية', 'آث منصور|أعمر|أغبالو|الأخضرية|الأسنام|البويرة|الحاكمية|الحجرة الزرقاء|الخبوزية|الدشمية|العجيبة|المعمورة|المقراني|الهاشمية|أمشدالة|أهل القصر|أولاد راشد|أيت لعزيز|بئر غبالو|برج أوخريص|بشلول|بودربالة|بوكرم|تاغزوت|تاقديت|جباحية|حنيف|حيزر|ديرة|روراوة|ريدان|زبربر|سحاريج|سور الغزلان|سوق الخميس|شرفة|عين الترك|عين الحجر|عين العلوي|عين بسام|قادرية|قرومة|مزدور|معلة|وادي البردي'],
  'تمنراست': ['تمنراست', 'ابلسة|أدلس|تاظروك|تمنراست|عين امقل'],
  'تبسة': ['تبسة|بئر العاتر|الونزة', 'الحمامات|الحويجبات|الشريعة|العقلة|العقلة المالحة|العوينات|الكويف|الماء الابيض|المريج|المزرعة|الونزة|أم علي|بئر الذهب|بئر العاتر|بئر مقدم|بجن|بكارية|بوخضرة|بولحاف الدير|تبسة|ثليجان|سطح قنطيس|صفصاف الوسرى|عين الزرقاء|فركان|قريقر|مرسط|نقرين'],
  'تلمسان': ['تلمسان|منصورة|سبدو', 'البويهي|الحناية|الرمشي|السواحلية|السواني|العريشة|العزايل|الغزوات|الفحول|القور|أولاد رياح|أولاد ميمون|باب العسة|بن سكران|بني بهدل|بني بوسعيد|بني خلاد|بني سنوس|بني صميل|بني مستر|بني وارسوس|بوحلو|تلمسان|تيانت|تيرني بني هديل|جبالة|حمام بوغرارة|دار يغمراسن|زناتة|سبدو|سبعة شيوخ|سوق الثلاثاء|سيدي الجيلالي|سيدي العبدلي|سيدي مجاهد|شتوان|صبرة|عمير|عين الكبيرة|عين النحالة|عين تالوت|عين غرابة|عين فتاح|عين فزة|عين يوسف|فلاوسن|مرسى بن مهيدي|مسيردة الفواقة|مغنية|منصورة|ندرومة|هنين|وادي الخضر'],
  'تيارت': ['تيارت|فرندة|قصر الشلالة', 'الرحوية|الرشايقة|السبت|السبعين|السوقر|الفايجة|الناظورة|النعيمة|بوقرة|تاقدمت|تخمرت|توسنينة|تيارت|تيدة|جبيلات الرصفاء|جيلالي بن عمار|حمادية|دحموني|زمالة الأمير عبد القادر|سرغين|سي عبد الغني|سيدي بختي|سيدي حسني|سيدي عبد الرحمن|سيدي علي ملال|شحيمة|عين الحديد|عين الذهب|عين بوشقيف|عين دزاريت|عين كرمس|فرندة|قرطوفة|قصر الشلالة|مادنة|مدروسة|مدريسة|مشرع الصفا|مغيلة|ملاكو|مهدية|وادي ليلي'],
  'تيزي وزو': ['تيزي وزو|عزازقة', 'إبودرارن|أبي يوسف|أزفون|أسي يوسف|إعــكورن|أغريب|إفــرحــونان|إفليـــسن|اقبيل|أقرو|أقني قغران|الأربعــاء ناث إيراثن|إمســوحال|أيت أومالو|أيت بــوادو|أيت بومهدي|أيت تودرت|أيت خليلي|أيت شافع|أيت عقـواشة|أيت عيسى ميمون|أيت محمود|أيت يحي موسى|أيت يحيى|إيجــار|إيرجـــن|إيفيغاء|إيلولة أومـــالو|إيلـيــلتـن|بني دوالة|بنــــي زمنزار|بني زيكــي|بني عيسي|بني يني|بوجيمة|بوزقــن|بوغني|بونوح|تادمايت|تيرمتين|تيزي راشد|تيزي غنيف|تيزي نثلاثة|تيزي وزو|تيقـزيرت|تيمـيزار|ذراع الميزان|ذراع بن خدة|زكري|سوق الإثنين|سيدي نعمان|صوامـــع|عزازقة|عين الحمام|عين الزاوية|فريحة|فريقات|ماكودة|مشطراس|معـــاتقة|مقــلع|مكيرة|ميزرانـــة|واسيف|واضية|واقنون|يطــافن'],
  'الجزائر': ['باب الزوار|بابا حسن|براقي|بئر مراد رايس|بئر توتة|بئر خادم|برج البحري|الشراقة|جسر قسنطينة|الدرارية|حسين داي|القبة|الكاليتوس|رغاية|زرالدة', 'ابن عكنون|الابيار|الجزائر الوسطى|الحراش|الحمامات|الخرايسية|الدار البيضاء|الدرارية|الدويرة|الرايس حميدو|الرحمانية|الرويبة|السحاولة|الشراقة|العاشور|القبة|القصبة|الكاليتوس|المحمدية|المدنية|المرادية|المرسى|المعالمة|المغارية|اولاد شبل|اولاد فايت|باب الزوار|باب الوادي|بابا حسن|بئر توتة|بئر خادم|بئر مراد رايس|باش جراح|براقي|برج البحري|برج الكيفان|بني مسوس|بوروبة|بوزريعة|بولوغين بن زيري|تسالة المرجة|جسر قسنطينة|حسين داي|حيدرة|دالي ابراهيم|رغاية|زرالدة|سطاوالي|سويدانية|سيدي امحمد|سيدي موسى|عين بنيان|عين طاية|محمد بلوزداد|هراوة|وادي السمار|وادي قريش'],
  'الجلفة': ['الجلفة|عين وسارة', 'الادريسية|الجلفة|الخميس|الشارف|القديد|أم العظام|بن يعقوب|بنهار|بويرة الأحداب|بيرين|تعظميت|حاسي العش|حاسي بحبح|حاسي فدول|حد الصحاري|دار الشيوخ|دلدول|دويس|زعفران|زكار|سد الرحال|سلمانة|سيدي بايزيد|سيدي لعجال|عمورة|عين الإبل|عين الشهداء|عين فقه|عين معبد|عين وسارة|فيض البطمة|قرنيني|قطارة|مجبارة|مسعد|مليليحة'],
  'جيجل': ['جيجل|الميلية', 'أراقن سويسي|الامير عبد القادر|الجمعة بني حبيبي|السطارة|الشحنة|الشقفة|الطاهير|العنصر|العوانة|القنار نشفي|الميلية|أولاد رابح|أولاد يحيى خدروش|برج الطهر|بودريعة بني ياجيس|بوراوي بلهادف|بوسيف أولاد عسكر|تاكسنة|جيجل|جيملة|خيري واد عجول|زيامة منصورية|سلمى بن زيادة|سيدي عبد العزيز|سيدي معروف|غبالة|قاوس|وجانة'],
  'سطيف': ['سطيف|عين ولمان|العلمة', 'التلة|الحامة|الدهامشة|الرصفة|الطاية|العلمة|الولجة|أوريسيا|أولاد تبان|أولاد سي أحمد|أولاد صابر|أولاد عدوان|ايت تيزي|أيت نوال مزادة|بابور|بئر العرش|بئر حدادة|بازر سكرة|بلاعة|بني شبانة|بني عزيز|بني فودة|بني موحلي|بني ورتيلان|بني وسين|بوسلام|بوطالب|بوعنداس|بوقاعة|بيضاء برج|تاشودة|تالة إيفاسن|تيزي نبشار|جميلة|حربيل|حمام السخنة|حمام قرقور|ذراع قبيلة|سرج الغول|سطيف|صالح باي|عموشة|عين أرنات|عين أزال|عين الحجر|عين الروى|عين السبت|عين الكبيرة|عين عباسة|عين لقراج|عين ولمان|قجال|قصر الابطال|قلال|قلتة زرقاء|قنزات|ماوكلان|مزلوق|معاوية|واد البارد'],
  'سعيدة': ['سعيدة', 'الحساسنة|المعمورة|أولاد إبراهيم|أولاد خالد|تيرسين|دوي ثابت|سعيدة|سيدي احمد|سيدي بوبكر|سيدي عمر|عين الحجر|عين السخونة|عين السلطان|مولاي العربي|هونت|يوب'],
  'سكيكدة': ['سكيكدة|عزابة|القل|الحروش', 'الحدائق|الحروش|الزيتونة|السبت|الشرايع|الغدير|القل|الكركرة|المرسى|الولجة بولبلوط|أم الطوب|أولاد حبابة|أولاد عطية|بكوش لخضر|بن عزوز|بني بشير|بني زيد|بني ولبان|بوشطاطة|بين الويدان|تمالوس|جندل سعدي محمد|حمادي كرومة|خناق مايو|رمضان جمال|زردازة|سكيكدة|سيدي مزغيش|صالح بو الشعور|عزابة|عين بوزيان|عين زويت|عين شرشار|عين قشرة|فلفلة|قنواع|مجاز الدشيش|وادي الزهور'],
  'سيدي بلعباس': ['سيدي بلعباس', 'الحصيبة|السهالة الثورة|الضاية|العمارنة|بئر الحمام|بضرابين المقراني|بلعربي|بن باديس|بن عشيبة شلية|بوجبهة البرج|بوخنفيس|تاودموت|تسالة|تغاليمت|تفسور|تلاغ|تلموني|تنيرة|حاسي دحو|حاسي زهانة|راس الماء|رجم دموش|زروالة|سفيزف|سيدي ابراهيم|سيدي بلعباس|سيدي حمادوش|سيدي خالد|سيدي دحو الزاير|سيدي شعيب|سيدي علي بن يوب|سيدي علي بوسيدي|سيدي لحسن|سيدي يعقوب|شيطوان البلايلة|طابية|عين أدن|عين البرد|عين الثريد|عين تندمين|عين قادة|لمطار|مرحوم|مرين|مزاورو|مسيد|مصطفى بن ابراهيم|مكدرة|مولاي سليسن|وادي السبع|وادي تاوريرة|وادي سفيون'],
  'عنابة': ['عنابة|البوني', 'البوني|التريعات|الحجار|الشرفة|العلمة|برحال|سرايدي|سيدي عمار|شطايبي|عنابة|عين الباردة|واد العنب'],
  'قالمة': ['قالمة', 'الدهوارة|الركنية|الفجوج|برج صباط|بلخير|بن جراح|بني مزلين|بوحشانة|بوحمدان|بوشقوف|بوعاتي محمود|بومهرة أحمد|تاملوكة|جبالة الخميسي|حمام النبايل|حمام دباغ|رأس العقبة|سلاوة عنونة|عين العربي|عين بن بيضاء|عين رقادة|عين صندل|عين مخلوف|قالمة|قلعة بوصبع|لخزارة|مجاز الصفاء|مجاز عمار|نشماية|هواري بومدين|هيليوبوليس|وادي الزناتي|وادي الشحم|وادي فراغة'],
  'قسنطينة': ['قسنطينة|الخروب', 'أبن باديس الهرية|ابن زياد|الخروب|أولاد رحمون|بني حميدان|بوجريو مسعود|حامة بوزيان|ديدوش مراد|زيغود يوسف|عين السمارة|عين عبيد|قسنطينة'],
  'المدية': ['المدية', 'البرواقية|الحمدانية|الحوضان|الربعية|الزبيرية|السانق|السواقي|الشهبونية|العزيزية|العمارية|العوينات|العيساوية|القلب الكبير|الكاف الاخضر|المدية|أم الجليل|أولاد إبراهيم|أولاد امعرف|أولاد بوعشرة|أولاد دايد|أولاد عنتر|أولاد هلال|بئر بن عابد|بعطة|بن شكاو|بني سليمان|بوسكن|بوشراحيل|بوعيش|بوعيشون|بوغار|بوغزول|تابلاط|تفراوت|تمسقيدة|تيزي مهدي|ثلاث دوائر|جواب|حناشة|خمس جوامع|دراق|ذراع السمار|سدراية|سغوان|سي المحجوب|سيدي الربيع|سيدي دامد|سيدي زهار|سيدي زيان|سيدي نعمان|شلالة العذاورة|شنيقل|عزيز|عوامري|عين اقصير|عين بوسيف|قصر البخاري|مجبر|مزغنة|مغراوة|مفاتحة|ميهوب|وادي حربيل|وزرة'],
  'مستغانم': ['مستغانم|سيدي لخضر', 'الحسيان (بني ياحي|السوافلية|الطواهرية|أولاد بوغالم|أولاد مع الله|بن عبد المالك رمضان|بوقيراط|تزقايت|حاسي ماماش|حجاج|خضرة|خير الدين|ستيدية|سور|سيدي بلعطار|سيدي علي|سيدي لخضر|سيرات|صفصاف|صيادة|عشعاشة|عين بودينار|عين تادلس|عين سيدي الشريف|عين نويسي|فرناقة|ماسرة|مزغران|مستغانم|منصورة|نكمارية|وادي الخير'],
  'المسيلة': ['المسيلة|بوسعادة', 'الحوامد|السوامع|المسيلة|المطارفة|المعاضيد|الهامل|امجدل|أولاد دراج|أولاد سليمان|أولاد سيدي ابراهيم|أولاد عدي لقبالة|أولاد ماضي|أولاد منصور|بئر فضة|برهوم|بلعايبة|بن زوه|بن سرور|بني يلمان|بوسعادة|بوطي السايح|تارمونت|تامسة|جبل مساعد|حمام الضلعة|خبانة|خطوطي سد الجير|دهاهنة|زرزور|سليم|سيدي امحمد|سيدي عامر|سيدي عيسى|سيدي هجرس|شلال|عين الحجل|عين الخضراء|عين الريش|عين الملح|عين فارس|محمد بوضياف|مسيف|معاريف|مقرة|مناعة|ولتام|ونوغة'],
  'معسكر': ['معسكر|المحمدية', 'البرج|الحشم|السهايلية|الشرفاء|العلايمية|الغمري|القرط|القطنة|القعدة|المأمونية|المحمدية|المطمور|المنور|بنيان|بوحنيفية|بوهني|تيزي|تيغنيف|حسين|خلوية|رأس عين عميروش|زلامطة|زهانة|سجرارة|سيدي بوسعيد|سيدي عبد الجبار|سيدي عبد المومن|سيدي قادة|سيق|عقاز|عوف|عين أفرص|عين فارس|عين فراح|عين فكان|غروس|غريس|فراقيق|فروحة|قرجوم|ماقضة|ماوسة|معسكر|مقطع الدوز|نسمط|وادي الأبطال|وادي التاغية'],
  'ورقلة': ['ورقلة|حاسي مسعود', 'البرمة|الرويسات|انقوسة|حاسي بن عبد الله|حاسي مسعود|سيدي خويلد|عين البيضاء|ورقلة'],
  'وهران': ['وهران|بئر الجير|سيدي الشحمي', 'أرزيو|البراية|السانية|العنصر|الكرمة|المرسى الكبير|بئر الجير|بطيوة|بن فريحة|بوتليليس|بوسفر|بوفاتيس|حاسي بن عقبة|حاسي بونيف|حاسي مفسوخ|سيدي الشحمي|سيدي بن يبقى|طفراوي|عين البية|عين الترك|عين الكرمة|قديل|مرسى الحجاج|مسرغين|وادي تليلات|وهران'],
  'البيض': ['البيض', 'اربوات|الأبيض سيدي الشيخ|البنود|البيض|الخيثر|الشقيق|الغاسول|الكاف الأحمر|المحرة|بريزينة|بوسمغون|بوعلام|بوقطب|توسمولين|رقاصة|ستيتن|سيدي سليمان|سيدي طيفور|سيدي عامر|شلالة|عين العراك|كراكدة'],
  'إليزي': ['إيليزي', 'إن أمناس|إيليزي|برج عمر إدريس|دبداب'],
  'برج بوعريريج': ['برج بوعريرج|رأس الوادي', 'الحمادية|الرابطة|العش|العناصر|القصور|القلة|الماين|المنصورة|المهير|الياشير|أولاد أبراهم|أولاد دحمان|أولاد سيدي ابراهيم|بئر قاصد علي|برج الغدير|برج بوعريرج|برج زمورة|بليمور|بن داود|تسامرت|تفرق|تقلعيت|تيكستار|ثنية النصر|جعافرة|حرازة|حسناوة|خليل|رأس الوادي|سيدي أمبارك|عين تاغروت|عين تسرة|غيلاسة|مجانة'],
  'بومرداس': ['بومرداس|برج منايل|أولاد موسى|دلس', 'أعفير|الاربعطاش|الثنية|الخروبة|الناصرية|أولاد عيسى|أولاد موسى|أولاد هداج|برج منايل|بغلية|بن شود|بني عمران|بودواو|بودواو البحري|بوزقزة قدارة|بومرداس|تاورقة|تيجلابين|تيمزريت|جنات|حمادي|خميس الخشنة|دلس|زموري|سوق الحد|سي مصطفى|سيدي داود|شعبة العامر|عمال|قورصو|لقاطة|يسر'],
  'الطارف': ['الطارف', 'البسباس|الذرعـان|الزيتونة|السوارخ|الشافية|الشط|الطارف|العيون|القالة|بحيرة الطيور|بريحان|بن مهيدي|بوثلجة|بوحجار|بوقوس|حمام بني صالح|رمل السوق|زريزر|شبيطة مختار|شحاني|عصفور|عين العسل|عين الكرمة|وادي الزيتون'],
  'تندوف': ['تندوف', 'أم العسل|تندوف'],
  'تيسمسيلت': ['تيسمسيلت', 'الأربعاء|الأزهرية|العيون|المعاصم|الملعب|اليوسفية|أولاد بسام|برج الأمير عبد القادر|برج بونعامة|بني شعيب|بني لحسن|بوقائد|تملاحت|تيسمسيلت|ثنية الاحد|خميستي|سيدي العنتري|سيدي بوتوشنت|سيدي سليمان|سيدي عابد|عماري|لرجام'],
  'الوادي': ['الوادي', 'البياضة|الحمراية|الدبيلة|الرباح|الرقيبة|الطالب العربي|الطريفاوي|العقلة|المقرن|النخلة|الوادي|اميه وانسة|بن قشة|تغزوت|حاسي خليفة|حساني عبد الكريم|دوار الماء|سيدي عون|قمار|كوينين|وادي العلندة|ورماس'],
  'خنشلة': ['خنشلة', 'الحامة|الرميلة|المحمل|الولجة|انسيغة|أولاد رشاش|بابار|بغاي|بوحمامة|تاوزيانت|جلال|خنشلة|خيران|ششار|شلية|طامزة|عين الطويلة|قايس|متوسة|مصارة|يابوس'],
  'سوق أهراس': ['سوق أهراس', 'الحدادة|الحنانشة|الخضارة|الدريعة|الراقوبة|الزعرورية|الزوابي|المراهنة|المشروحة|أم العظايم|أولاد إدريس|أولاد مومن|بئر بوحوش|تاورة|ترقالت|تيفاش|خميسة|سافل الويدان|سدراتة|سوق أهراس|سيدي فرج|عين الزانة|عين سلطان|مداوروش|وادي الكبريت|ويلان'],
  'تيبازة': ['تيبازة|القليعة', 'أحمر العين|أغبال|الأرهاط|الحطاطبة|الداموس|الشعيبة|القليعة|الناظور|بني ميلك|بواسماعيل|بورقيقة|بوهارون|تيبازة|حجرة النص|حجوط|خميستي|دواودة|سيدي راشد|سيدي سميان|سيدي عامر|سيدي غيلاس|شرشال|عين تاقورايت|فوكة|قوراية|مراد|مسلمون|مناصر'],
  'ميلة': ['ميلة|شلغوم العيد|تاجنانت', 'أحمد راشدي|اعميرة اراس|التلاغمة|الرواشد|الشيقارة|العياضي برباس|القرارم قوقة|أولاد اخلوف|بن يحي عبد الرحمن|بوحاتم|تاجنانت|ترعي باينان|تسالة لمطاعي|تسدان حدادة|تيبرقنت|حمالة|دراحي بوصلاح|زغاية|سيدي خليفة|سيدي مروان|شلغوم العيد|عين البيضاء أحريش|عين التين|عين الملوك|فرجيوة|مشيرة|ميلة|مينار زارزة|وادي العثمانية|وادي النجاء|وادي سقان|يحي بني قشة'],
  'عين الدفلى': ['عين الدفلى|خميس مليانة', 'الحسانية|الحسينية|الروينة|العامرة|العبادية|العطاف|الماين|المخاطرية|بئر ولد خليفة|بربوش|برج الأمير خالد|بطحية|بلعاص|بن علال|بوراشد|بومدفع|تاشتة زقاغة|تبركانين|جليدة|جمعة أولاد الشيخ|جندل|حمام ريغة|خميس مليانة|زدين|سيدي الأخضر|طارق بن زياد|عريب|عين الاشياخ|عين البنيان|عين التركي|عين الدفلى|عين السلطان|عين بويحيى|مليانة|واد الجمعة|وادي الشرفاء'],
  'النعامة': ['المشرية', 'البيوض|القصدير|المشرية|النعامة|تيوت|جنين بورزق|سفيسيفة|عسلة|عين الصفراء|عين بن خليل|مغرار|مكمن بن عمار'],
  'عين تموشنت': ['عين تموشنت', 'أغلال|الأمير عبد القادر|الحساسنة|العامرية|المالح|المساعيد|أولاد الكيحل|أولاد بوجمعة|بني صاف|بوزجار|تارقة|تامزورة|حاسي الغلة|حمام بوحجر|سيدي بن عدة|سيدي بومدين|سيدي صافي|سيدي ورياش|شعبة اللحم|شنتوف|عقب الليل|عين الأربعاء|عين الطلبة|عين الكيحل|عين تموشنت|وادي الصباح|وادي برقش|ولهاصة الغرابة'],
  'غرداية': ['غرداية', 'العطف|القرارة|المنصورة|بريان|بونورة|زلفانة|سبسب|ضاية بن ضحوة|غرداية|متليلي'],
  'غليزان': ['غليزان', 'الحاسي|الحمادنة|الرمكة|القطار|القلعة|المطمر|الولجة|أولاد سيدي الميهوب|أولاد يعيش|بلعسل بوزقزة|بن داود|بني درقن|بني زنطيس|جديوية|حد الشكالة|حمري|دار بن عبد الله|زمورة|سوق الحد|سيدي أمحمد بن علي|سيدي امحمد بن عودة|سيدي خطاب|سيدي سعادة|سيدي لزرق|عمي موسى|عين الرحمة|عين طارق|غليزان|لحلاف|مازونة|مديونة|مرجة سيدي عابد|منداس|وادي الجمعة|وادي السلام|وادي رهيو|واريزان|يلل'],
  'تيميمون': ['تيميمون', 'المطارفة|أوقروت|أولاد السعيد|أولاد عيسى|تنركوك|تيميمون|دلدول|شروين|طالمين|قصر قدور'],
  'برج باجي مختار': ['', ''],
  'أولاد جلال': ['أولاد جلال', 'الدوسن|الشعيبة|أولاد جلال|بسباس|رأس الميعاد|سيدي خالد'],
  'بني عباس': ['بني عباس', 'إقلي|القصابي|الواتة|أولاد خضير|بن يخلف|بني عباس|تامترت|تبلبالة|تيمودي|كرزاز'],
  'عين صالح': ['عين صالح', 'إينغر|عين صالح|فقارة الزوى'],
  'عين قزام': ['', ''],
  'تقرت': ['تقرت', 'الحجيرة|الزاوية العابدية|الطيبات|العالية|المقارين|المنقر|النزلة|بلدة اعمر|بن ناصر|تبسبست|تقرت|تماسين|سيدي سليمان'],
  'جانت': ['برج الحواس', 'برج الحواس|جانت'],
  'المغير': ['المغير|جامعة|المرارة|أم الطيور|سيدي عمران|سيدي خليل|سطيل|تندلة', 'المرارة|المغير|أم الطيور|تندلة|جامعة|سطيل|سيدي خليل|سيدي عمران'],
  'المنيعة': ['المنيعة', 'المنيعة|حاسي الفحل|حاسي القارة']
};
const COMMUNE_LABELS = { 'برج بوعريرج': 'برج بوعريريج' }; // مكتوبة هكذا عند شركة التوصيل، ونعرضها للزبون صحيحة
function communesOf(wilaya) {
  const [offices, all] = (COMMUNES[wilaya] || ['', '']).map(names => names.split('|').filter(Boolean));
  return { offices, all };
}
function communeLabel(name) { return COMMUNE_LABELS[name] || name; }
const WILAYAS = Object.keys(COMMUNES);
let deliveryPrices = null; // { 'الجزائر': { home, agency } } أو null إذا لم تُحمَّل بعد
async function loadDelivery() {
  try { deliveryPrices = (await fetchJSON('/api/delivery/all')).byWilaya || {}; }
  catch (e) { console.warn('delivery:', e); deliveryPrices = null; }
}
function deliveryOf(wilaya) {
  const d = deliveryPrices?.[wilaya] || {};
  // لا توصيل بلا بلديات، ولا استلام من الوكالة في ولاية بلا وكالات، حتى لو كان لها سعر
  const { offices, all } = communesOf(wilaya);
  return { home: all.length ? Number(d.home) || 0 : 0, agency: offices.length ? Number(d.agency) || 0 : 0 };
}

// ==================== إتمام الطلب ====================
const DRAFT_KEY = 'babyshop_checkout_draft';
const DRAFT_FIELDS = ['FirstName', 'LastName', 'Phone1', 'Phone2', 'Wilaya', 'Municipality', 'Address'];
const CONFIRM_LABEL = '<i class="fa-solid fa-check-circle"></i> تأكيد الطلب';
let sending = false;
// الولايات التي لها سعر توصيل في لوحة التحكم فقط. إذا لم تُحمَّل الأسعار بعد نعرض كل ما تخدمه شركة التوصيل
function renderWilayas() {
  const select = byId('checkoutWilaya'), current = select.value;
  const served = WILAYAS.filter(w => deliveryOf(w).home > 0 || deliveryOf(w).agency > 0);
  const list = served.length ? served : WILAYAS.filter(w => communesOf(w).all.length), key = list.join('|');
  if (select.dataset.key === key) return;
  select.innerHTML = '<option value="">-- اختر الولاية --</option>' + list.map(w => `<option value="${w}">${String(WILAYAS.indexOf(w) + 1).padStart(2, '0')} - ${w}</option>`).join('');
  select.value = list.includes(current) ? current : '';
  select.dataset.key = key;
}
renderWilayas();

function selectedDelivery() { return document.querySelector('input[name="delivery"]:checked')?.value || ''; }
function deliveryCost() { return deliveryOf(byId('checkoutWilaya').value)[selectedDelivery()] || 0; }
function setCheckoutError(message) { byId('checkoutError').textContent = message; byId('checkoutError').style.display = message ? 'block' : 'none'; }

function saveDraft() {
  const draft = { delivery: selectedDelivery() };
  DRAFT_FIELDS.forEach(f => { draft[f] = byId('checkout' + f).value; });
  writeStorage(DRAFT_KEY, draft);
}
// ما يُطلب الآن: منتج "اطلب الآن" وحده، أو كل ما في السلة
function checkoutItems() { return directItem ? [directItem].filter(it => it.qty > 0) : cart; }
function openCheckout(item = null) {
  if (sending) return showToast('جارٍ إرسال طلبك السابق، انتظر لحظة', 'info');
  directItem = item;
  if (!checkoutItems().length) return showToast('السلة فارغة', 'error');
  const draft = readStorage(DRAFT_KEY, {});
  DRAFT_FIELDS.forEach(f => { if (draft[f]) byId('checkout' + f).value = draft[f]; });
  const radio = document.querySelector(`input[name="delivery"][value="${draft.delivery === 'agency' ? 'agency' : 'home'}"]`);
  radio.checked = true;
  renderCommunes(draft.Municipality || byId('checkoutMunicipality').value); // بلدية المسودة تحتاج قائمتها أولاً
  setCheckoutError('');
  byId('checkoutModal').classList.add('show');
  lockScroll();
  updateCheckout();
}
function closeCheckout() { byId('checkoutModal').classList.remove('show'); lockScroll(); }

function renderCheckoutItems() {
  const items = checkoutItems(), locked = sending ? 'disabled' : '';
  byId('checkoutItems').innerHTML = items.map((item, i) => {
    const p = findProduct(item.productId), option = p?.colors[item.colorIndex];
    if (!option) return '';
    return `<div class="checkout-item">
      ${mediaHtml(coverOf(option), p.name, { width: 160 })}
      <div class="checkout-item-info"><strong>${esc(p.name)}</strong><small>${esc([option.label, item.age].filter(Boolean).join(' · '))}</small><span>${money(item.price * item.qty)}</span></div>
      <div class="qty-control"><button type="button" aria-label="إنقاص" ${item.qty > 1 ? locked : 'disabled'} onclick="changeCheckoutQty(${i}, -1)">−</button><span>${item.qty}</span><button type="button" aria-label="زيادة" ${locked} onclick="changeCheckoutQty(${i}, 1)">+</button></div>
      ${items.length > 1 ? `<button type="button" class="checkout-item-remove" title="حذف" aria-label="حذف" ${locked} onclick="removeCheckoutItem(${i})"><i class="fa-solid fa-trash"></i></button>` : ''}
    </div>`;
  }).join('');
  byId('cartKeptHint').textContent = directItem && cart.length ? 'المنتجات الموجودة في سلتك محفوظة، وليست ضمن هذا الطلب.' : '';
}
function changeCheckoutQty(index, delta) {
  const item = checkoutItems()[index];
  if (!item || sending) return;
  item.qty = Math.min(999, Math.max(1, item.qty + delta));
  if (!directItem) { saveCart(); renderCart(); }
  setCheckoutError('');
  updateCheckout();
}
function removeCheckoutItem(index) {
  if (directItem || sending || !cart[index]) return;
  removeFromCart(cart[index].itemId);
  setCheckoutError('');
  updateCheckout();
}

// قائمة بلديات الولاية المختارة. لا تُعاد كتابتها إلا إذا تغيّرت الولاية أو طريقة التوصيل، حتى لا يضيع اختيار الزبون
function renderCommunes(wanted) {
  const select = byId('checkoutMunicipality'), wilaya = byId('checkoutWilaya').value, agency = selectedDelivery() === 'agency';
  // ولاية جديدة = اختيار جديد (نفس الاسم قد يوجد في ولايتين، مثل المحمدية)
  wanted ??= select.dataset.wilaya === wilaya ? select.value : '';
  const key = `${wilaya}|${agency}`;
  if (select.dataset.key === key && select.value === wanted) return;
  const { offices, all } = communesOf(wilaya), list = agency ? offices : all;
  select.innerHTML = `<option value="">${!wilaya ? 'اختر الولاية أولاً' : agency ? '-- اختر بلدية الوكالة --' : '-- اختر البلدية --'}</option>`
    + list.map(m => `<option value="${esc(m)}">${esc(communeLabel(m))}</option>`).join('');
  select.value = list.includes(wanted) ? wanted : agency && list.length === 1 ? list[0] : '';
  select.disabled = !wilaya;
  select.dataset.key = key;
  select.dataset.wilaya = wilaya;
}

function updateCheckout() {
  renderCheckoutItems();
  renderWilayas();
  const wilaya = byId('checkoutWilaya').value, prices = deliveryOf(wilaya);
  document.querySelectorAll('.delivery-option').forEach(label => {
    const price = prices[label.dataset.option], input = label.querySelector('input');
    label.style.display = price > 0 ? 'block' : 'none';
    label.querySelector('[data-price]').textContent = money(price);
    input.disabled = !(price > 0);
  });
  // إذا كانت الطريقة المختارة غير متاحة في هذه الولاية ننتقل إلى المتاحة
  if (wilaya && !prices[selectedDelivery()]) {
    const other = ['home', 'agency'].find(type => prices[type] > 0);
    if (other) document.querySelector(`input[name="delivery"][value="${other}"]`).checked = true;
  }
  renderCommunes();
  const cost = deliveryCost(), unavailable = !!wilaya && !cost;
  byId('deliveryHint').textContent = !wilaya ? 'اختر الولاية أولاً ليظهر سعر التوصيل'
    : unavailable ? (deliveryPrices ? 'التوصيل غير متاح لهذه الولاية حالياً' : 'تعذّر تحميل أسعار التوصيل — تحقق من الإنترنت ثم أعد اختيار الولاية')
    : selectedDelivery() === 'agency' ? 'تستلم طلبك من وكالة التوصيل في البلدية التي تختارها' : '';
  const items = checkoutItems(), subtotal = subtotalOf(items);
  byId('summaryItemsCount').textContent = countOf(items);
  byId('summarySubtotal').textContent = money(subtotal);
  byId('summaryDelivery').textContent = cost ? money(cost) : '—';
  byId('summaryTotal').textContent = money(subtotal + cost);
  const btn = byId('btnConfirmOrder');
  btn.disabled = sending || unavailable;
  btn.innerHTML = sending ? '<i class="fa-solid fa-spinner fa-spin"></i> جارٍ إرسال الطلب...' : unavailable ? 'التوصيل غير متاح لهذه الولاية' : CONFIRM_LABEL;
}
byId('checkoutForm').addEventListener('input', () => { setCheckoutError(''); saveDraft(); });
byId('checkoutForm').addEventListener('change', async (e) => {
  updateCheckout(); // البلديات تظهر فوراً، ولا تنتظر أسعار التوصيل
  if (e.target.id === 'checkoutWilaya' && !deliveryPrices) { await loadDelivery(); updateCheckout(); }
  saveDraft();
});

function cleanPhone(value) {
  return value.replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^\d+]/g, '').replace(/^(\+|00)213/, '0').replace(/^00/, '0');
}
// نفس الطلب يحمل نفس الرمز مهما أُعيد إرساله، فلا يُسجَّل مرتين إذا انقطع الإنترنت
function orderRef(order) {
  const content = JSON.stringify(order), saved = readStorage('babyshop_order_ref', {});
  if (saved.content === content) return saved.ref;
  const ref = newId() + newId();
  writeStorage('babyshop_order_ref', { content, ref });
  return ref;
}

async function submitOrder() {
  if (sending) return;
  const form = byId('checkoutForm');
  if (!form.checkValidity()) return form.reportValidity();
  const direct = directItem;
  if (!checkoutItems().length) return setCheckoutError('السلة فارغة');
  const phone1 = cleanPhone(byId('checkoutPhone1').value), phone2 = cleanPhone(byId('checkoutPhone2').value);
  if (!/^0[567]\d{8}$/.test(phone1)) { setCheckoutError('رقم الهاتف غير صحيح: 10 أرقام تبدأ بـ 05 أو 06 أو 07'); return byId('checkoutPhone1').focus(); }
  if (phone2 && !/^0\d{8,9}$/.test(phone2)) { setCheckoutError('رقم الهاتف الثاني غير صحيح'); return byId('checkoutPhone2').focus(); }
  if (!deliveryCost()) return setCheckoutError('التوصيل غير متاح لهذه الولاية حالياً');

  const order = {
    firstName: byId('checkoutFirstName').value.trim(), lastName: byId('checkoutLastName').value.trim(),
    phone1, phone2: phone2 || null,
    wilaya: byId('checkoutWilaya').value, municipality: byId('checkoutMunicipality').value.trim(), address: byId('checkoutAddress').value.trim(),
    deliveryMethod: selectedDelivery(), deliveryCost: deliveryCost(),
    items: checkoutItems().map(({ productId, colorIndex, colorName, age, qty, price }) => ({ productId, colorIndex, colorName, age, qty, price }))
  };
  sending = true;
  setCheckoutError('');
  updateCheckout();
  let res = null, result = {};
  try {
    res = await fetch('/api/orders', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...order, clientRef: orderRef(order) })
    });
    result = await res.json();
  } catch (e) { console.warn('order:', e); res = null; }
  sending = false;

  if (res?.ok) {
    // "اطلب الآن" لا يفرغ السلة، لكنه يحذف منها نفس المنتج حتى لا يُطلب مرة ثانية
    cart = direct ? cart.filter(it => !(it.productId === direct.productId && it.colorIndex === direct.colorIndex && it.age === direct.age)) : [];
    directItem = null;
    saveCart(); renderCart();
    localStorage.removeItem('babyshop_order_ref');
    closeCheckout();
    byId('infoBody').innerHTML = `<div class="order-done"><i class="fa-solid fa-circle-check"></i><h3>تم استلام طلبك بنجاح</h3>
      <p>رقم الطلب: <strong dir="ltr">${esc(result.displayId)}</strong></p><p>المبلغ عند الاستلام: <strong>${money(result.total)}</strong></p>
      <p class="info-text">سنتصل بك على الرقم <span dir="ltr">${esc(phone1)}</span> لتأكيد الطلب.</p>
      <button class="btn-confirm-order" onclick="closeInfo()">متابعة التسوق</button></div>`;
    byId('infoModal').classList.add('show');
    lockScroll();
    return;
  }
  updateCheckout();
  // تغيّر شيء منذ أن فتح الزبون الصفحة (نفاد، سعر، لون): نحدّث كل شيء ونترك له المراجعة
  if (res?.status === 409) {
    await Promise.all([loadProducts(), loadDelivery()]);
    syncCart();
    if (window.onProductsRefreshed) window.onProductsRefreshed();
    setCheckoutError(result.error);
    return showToast(result.error, 'error');
  }
  setCheckoutError(res ? (result.error || 'تعذّر تسجيل الطلب، حاول من جديد')
    : 'لم نتأكد من وصول طلبك: تحقق من الإنترنت ثم اضغط تأكيد من جديد (لن يُسجَّل الطلب مرتين).');
}

// ==================== الهيدر: الوضع الليلي، المفضلة، الشعار، التمرير ====================
(function setupHeader() {
  const toggle = byId('themeToggle');
  const setMode = (mode) => {
    document.documentElement.setAttribute('data-theme', mode);
    toggle.innerHTML = `<i class="fa-solid ${mode === 'dark' ? 'fa-sun' : 'fa-moon'}"></i>`;
  };
  setMode(localStorage.getItem('babyshop_theme') === 'dark' ? 'dark' : 'light');
  toggle.addEventListener('click', () => {
    const mode = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    setMode(mode);
    localStorage.setItem('babyshop_theme', mode);
  });

  // ضغطة = الصفحة الرئيسية. 5 ضغطات سريعة = لوحة التحكم (محمية بتسجيل الدخول على السيرفر)
  let clicks = 0, timer = null;
  byId('logo').addEventListener('click', (e) => {
    e.preventDefault();
    clearTimeout(timer);
    if (++clicks >= 5) { window.location.href = '/admin'; return; }
    timer = setTimeout(() => {
      if (clicks === 1) {
        if (window.onHomeClick) window.onHomeClick(); else window.location.href = '/';
      }
      clicks = 0;
    }, 350);
  });

  const header = byId('header'), backToTop = byId('backToTop');
  let ticking = false, compact = false;
  const onScroll = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => {
      const y = window.scrollY;
      backToTop.classList.toggle('show', y > 400);
      header.classList.toggle('scrolled', y > 50);
      // عتبتان مختلفتان (150 / 70) حتى لا يهتز الهيدر عند الحد
      if (!compact && y > 150) compact = true;
      else if (compact && y < 70) compact = false;
      header.classList.toggle('compact', compact);
      ticking = false;
    });
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();
  backToTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const isOpen = (id) => byId(id)?.classList.contains('show');
    if (isOpen('lightbox')) closeLightbox();
    else if (isOpen('infoModal')) closeInfo();
    else if (isOpen('editModal')) closeEditModal();
    else if (isOpen('checkoutModal')) closeCheckout();
    else closeCart();
  });
})();

// ==================== التهيئة ====================
updateWishlistBadge();
renderFooter();
// render يُستدعى فوراً بآخر نسخة محفوظة على جهاز الزبون (إن وُجدت)، ثم مرة ثانية فقط إذا تغيّر شيء في المتجر
const STORE_KEY = 'babyshop_store';
function useStore(data) {
  useProducts(data.products);
  useSettings(data.settings);
  applyTheme(data.theme);
  deliveryPrices = data.byWilaya || {};
  applySettings();
}
async function loadStore(render) {
  const saved = readStorage(STORE_KEY, null), savedText = JSON.stringify(saved);
  let shown = false;
  if (saved) {
    try { useStore(saved); renderCart(); render(); shown = true; }
    catch (e) { console.warn('saved store:', e); products = []; productsLoaded = false; }
  }
  try {
    const data = await fetchJSON('/api/store'), text = JSON.stringify(data);
    writeStorage(STORE_KEY, data);
    writeStorage('babyshop_colors', data.theme);
    if (!shown || text !== savedText) { useStore(data); render(); }
    syncCart();
  } catch (e) {
    console.warn('store:', e);
    if (!shown) { applySettings(); renderCart(); render(); }
  }
}
function loadErrorHtml() {
  return `<div class="page-note"><i class="fa-solid fa-wifi"></i><p>تعذّر تحميل المنتجات. تحقق من اتصال الإنترنت.</p><button class="note-btn" onclick="location.reload()">إعادة المحاولة</button></div>`;
}
// زيارة المتجر تذكّر السيرفر بتحديث حالات التوصيل (الرد محفوظ 10 دقائق، فلا يتكرر العمل)
setTimeout(() => fetch('/api/cron/shipping').catch(() => {}), 5000);
