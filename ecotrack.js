// الاتصال المباشر بحساب المتجر في Ecotrack، دون أي خدمة وسيطة
// التوثيق الرسمي: https://documenter.getpostman.com/view/14517169/Tz5je15g (الحد: 50 طلباً في الدقيقة)
const API = 'https://abdelivery.ecotrack.dz/api/v1/';

class EcotrackError extends Error {
  constructor(message, code) { super(message); this.name = 'EcotrackError'; this.code = code; }
}

const BUSINESS_ERRORS = {
  10001: ['تم تأكيد إرسال هذا الطرد من قبل، فلا يمكن تعديله أو حذفه', 'locked'],
  10002: ['شركة التوصيل لا تصل إلى هذه الولاية', 'no_delivery'],
  10003: ['لا يمكن طلب إرجاع هذا الطرد الآن', 'no_return']
};

async function request(token, method, path, { query, body, pdf = false } = {}) {
  const url = new URL(API + path);
  for (const [key, value] of Object.entries(query || {})) url.searchParams.set(key, value);
  let res, content;
  try {
    res = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: pdf ? 'application/pdf, application/json' : 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000)
    });
    content = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    throw new EcotrackError('لم يصل رد من Ecotrack، تحقق بعد قليل', 'no_answer');
  }
  if (res.status === 401) throw new EcotrackError('رفض Ecotrack الـ Token: انسخه من جديد من حسابك إلى الإعدادات', 'bad_token');
  if (res.status === 429) throw new EcotrackError('Ecotrack مشغول الآن، انتظر دقيقة ثم أعد المحاولة', 'rate_limited');
  if (pdf && res.ok && content.subarray(0, 1024).includes('%PDF')) return content;

  let data;
  try { data = JSON.parse(content.toString('utf8')); }
  catch (_) { throw new EcotrackError(`رد غير مفهوم من Ecotrack (${res.status})`, res.status >= 500 ? 'no_answer' : 'bad_answer'); }
  if (data?.errors) {
    const unknown = Object.keys(data.errors).every(field => /^trackings?(\.|$)/.test(field));
    throw new EcotrackError(unknown ? 'هذا الطرد غير موجود في Ecotrack' : 'رفض Ecotrack المعلومات: ' + Object.values(data.errors).flat().join(' — '),
      unknown ? 'not_found' : 'invalid');
  }
  if (!res.ok || data?.success === false) {
    const [message, code] = BUSINESS_ERRORS[data?.error] || [`رفض Ecotrack الطلب: ${data?.message || res.status}`, res.status >= 500 ? 'no_answer' : 'refused'];
    throw new EcotrackError(message, code);
  }
  if (pdf) throw new EcotrackError('لم يرسل Ecotrack ملف الملصق', 'bad_answer');
  return data;
}

// ==================== حالات الطرد ====================
// حالة الطرد في قوائم Ecotrack (get/orders/status) ← الحالة المحفوظة في المتجر والاسم المعروض
const STAGES = {
  prete_a_expedier: ['ready', 'جاهز للإرسال'], pret_a_expedier: ['ready', 'جاهز للإرسال'],
  prete_a_preparer: ['ready', 'جاهز للتحضير'], pret_a_preparer: ['ready', 'جاهز للتحضير'],
  en_preparation_stock: ['created', 'قيد التحضير من المخزن'], stock_en_preparation: ['created', 'قيد التحضير من المخزن'],
  en_ramassage: ['created', 'ينتظر أن تستلمه شركة التوصيل'], vers_hub: ['created', 'ينتظر وصوله إلى المحطة'], vers_station: ['created', 'ينتظر وصوله إلى المحطة'],
  en_hub: ['at_hub', 'في المحطة'], en_station: ['at_hub', 'في المحطة'],
  vers_wilaya: ['in_transit', 'في الطريق إلى الولاية'], en_preparation: ['in_transit', 'وصل إلى الولاية ويُحضَّر للتوصيل'],
  en_livraison: ['out_for_delivery', 'مع عامل التوصيل'], suspendu: ['on_hold', 'معلّق'], suspendus: ['on_hold', 'معلّق'],
  livre_non_encaisse: ['delivered', 'سُلّم'], encaisse_non_paye: ['delivered', 'سُلّم — المبلغ عند شركة التوصيل'], livre_encaisse_non_paye: ['delivered', 'سُلّم — المبلغ عند شركة التوصيل'],
  paiements_prets: ['delivered', 'سُلّم — المبلغ جاهز لك'], paiement_pret: ['delivered', 'سُلّم — المبلغ جاهز لك'],
  paye_et_archive: ['delivered', 'سُلّم ودُفع لك'], paiement_archive: ['delivered', 'سُلّم ودُفع لك'],
  retour_chez_livreur: ['return_in_transit', 'مرتجع عند عامل التوصيل'], retours_chez_livreur: ['return_in_transit', 'مرتجع عند عامل التوصيل'],
  retour_transit_entrepot: ['return_in_transit', 'مرتجع في الطريق'], retour_en_traitement: ['return_in_transit', 'مرتجع قيد المعالجة'], retours_en_traitement: ['return_in_transit', 'مرتجع قيد المعالجة'],
  retour_recu: ['returned', 'المرتجع جاهز لتستلمه'], retours_prets: ['returned', 'المرتجع جاهز لتستلمه'],
  retours_recu: ['returned', 'استلمتَ المرتجع'], retour_archive: ['returned', 'استلمتَ المرتجع'], retours_archive: ['returned', 'استلمتَ المرتجع'],
  annule: ['cancelled', 'ملغى']
};
// خطوات الطرد (get/tracking/info)
const STEPS = {
  order_information_received_by_carrier: ['created', 'أُكّد إرساله'], picked: ['picked_up', 'استلمته شركة التوصيل'], accepted_by_carrier: ['at_hub', 'في المحطة'],
  dispatched_to_driver: ['out_for_delivery', 'مع عامل التوصيل'], attempt_delivery: ['delivery_attempted', 'محاولة تسليم'],
  return_asked: ['return_in_transit', 'طُلب إرجاعه'], return_in_transit: ['return_in_transit', 'مرتجع في الطريق'], return_received: ['returned', 'استلمتَ المرتجع'],
  livred: ['delivered', 'سُلّم'], encaissed: ['delivered', 'سُلّم — المبلغ عند شركة التوصيل'], payed: ['delivered', 'سُلّم ودُفع لك']
};
const keyOf = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_');
const timeOf = (a) => a?.date ? new Date(`${a.date}T${a.time || '12:00:00'}+01:00`) : null; // توقيت الجزائر

function readStage(entry) {
  let [status, raw] = STAGES[keyOf(entry.status)] || ['unknown', String(entry.status || '').slice(0, 80)];
  // آخر سبب كتبه عامل التوصيل، مثل "الزبون لا يرد"
  const last = (Array.isArray(entry.activity) ? entry.activity : []).filter(a => a?.reason && !/remarque/i.test(a.reason)).pop();
  if (last && ['out_for_delivery', 'in_transit', 'on_hold'].includes(status)) {
    status = 'delivery_attempted';
    raw += ` — ${last.reason}`;
  }
  return { status, raw: raw.slice(0, 120), at: null };
}

function readSteps(info, tracking) {
  if (Array.isArray(info)) info = info.find(x => x?.tracking === tracking);
  else if (info?.[tracking]) info = info[tracking];
  if (!Array.isArray(info?.activity)) throw new EcotrackError('رد غير مفهوم من Ecotrack', 'bad_answer');
  const steps = info.activity.map(a => ({ at: timeOf(a), step: STEPS[keyOf(a?.status)] })).filter(s => s.step);
  if (!steps.length) return { status: 'ready', raw: 'جاهز للإرسال', at: null }; // لا خطوات قبل تأكيد الإرسال
  const [status, raw] = steps[steps.length - 1].step;
  const handedOver = steps.find(s => s.step[0] === 'delivered');
  return { status, raw, at: status === 'delivered' ? handedOver.at : null };
}

module.exports = function ecotrack(token) {
  const steps = async (tracking) => readSteps(await request(token, 'GET', 'get/tracking/info', { query: { tracking } }), tracking);
  // Map: رقم التتبع ← { status, raw, at } أو EcotrackError. القائمة أولاً (سؤال واحد لكل الطرود)، ثم طرداً طرداً لما لم يُذكر فيها
  const states = async (trackings) => {
    const found = new Map();
    let data = {};
    try { data = (await request(token, 'GET', 'get/orders/status', { query: { trackings: trackings.join(','), status: 'all' } }))?.data || {}; }
    catch (e) { if (['bad_token', 'rate_limited', 'no_answer'].includes(e.code)) throw e; }
    await Promise.all(trackings.map(async (tracking) => {
      try {
        const stage = data[tracking]?.status ? readStage(data[tracking]) : null;
        if (stage && !['unknown', 'delivered'].includes(stage.status)) return found.set(tracking, stage);
        const detail = await steps(tracking).catch(e => { if (stage) return null; throw e; }); // تاريخ التسليم في الخطوات فقط
        if (stage?.status === 'delivered') return found.set(tracking, { ...stage, at: detail?.at || null });
        // حالة لا نعرف اسمها ولا خطوات لها: نعرض اسمها كما هو، ولا نعتبرها "جاهزة للإرسال"
        found.set(tracking, stage && (!detail || detail.status === 'ready') ? stage : detail);
      } catch (e) { found.set(tracking, e); }
    }));
    return found;
  };
  return {
    states,
    check: () => request(token, 'GET', 'get/wilayas'),
    desks: () => request(token, 'GET', 'get/desks'),
    async create(order) {
      const data = await request(token, 'POST', 'create/order', { body: order });
      const tracking = data?.tracking || data?.data?.tracking;
      if (!tracking) throw new EcotrackError('لم يرسل Ecotrack رقم التتبع. تحقق من Ecotrack قبل إعادة الإرسال', 'no_answer');
      return String(tracking);
    },
    // طرود لم يؤكَّد إرسالها بعد: مرجع الطلب وهاتف الزبون ← رقم التتبع (حتى لا نضيف نفس الطلب مرتين)
    async waiting() {
      const data = await request(token, 'GET', 'get/orders');
      return new Map((data?.data || []).filter(p => p?.reference && STAGES[keyOf(p.status)]?.[0] === 'ready').map(p => [`${p.reference}|${String(p.phone).slice(-9)}`, String(p.tracking)]));
    },
    ship: (tracking) => request(token, 'POST', 'valid/order', { query: { tracking, ask_collection: 0 } }),
    remove: (tracking) => request(token, 'DELETE', 'delete/order', { query: { tracking } }),
    label: (tracking) => request(token, 'GET', 'get/order/label', { query: { tracking }, pdf: true })
  };
};
