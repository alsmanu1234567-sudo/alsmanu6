/**
 * services/reply-templates.mjs
 * ─────────────────────────
 * المسؤولية: قوالب ردود جاهزة تُطبَّق بضغطة واحدة داخل محرر الردود.
 * تعتمد على: لا شيء (بيانات فقط) — والتحقق يتم في auto-reply-interactive/carousel عند الاختبار
 * Exports: listTemplates, getTemplate, applyTemplate, validateTemplate
 */
import { validateInteractiveConfig } from './auto-reply-interactive.mjs';
import { validateCarousel } from './auto-reply-carousel.mjs';

const interactive = (type, config) => ({ replyType: type, replyContent: JSON.stringify(config) });

const TEMPLATES = [
  {
    id: 'menu',
    category: 'قوائم وأزرار',
    name: 'قائمة رئيسية بأزرار',
    icon: '🟣',
    description: 'رسالة ترحيب + 3 أزرار، وزر «خدماتنا» يفتح خطوة ثانية.',
    patch: {
      trigger: 'القائمة',
      triggerType: 'exact',
      folder: 'قوائم',
      ...interactive('button_quick', {
        text: 'أهلاً بك 👋\nاختر ما يناسبك من الأزرار:',
        entries: [
          { label: 'خدماتنا', type: 'quick', value: '', next: 'services' },
          { label: 'اتصل بنا', type: 'call', value: '24996050662' },
          { label: 'موقعنا', type: 'url', value: 'https://example.com' },
        ],
        steps: {
          services: {
            title: 'خدماتنا',
            text: 'نقدّم الخدمات التالية — اختر واحدة:',
            entries: [
              { label: 'التصميم', type: 'quick', value: 'التصميم: ننفّذ هوية بصرية كاملة.' },
              { label: 'البرمجة', type: 'quick', value: 'البرمجة: مواقع وتطبيقات حسب الطلب.' },
              { label: 'رجوع', type: 'quick', value: '', next: '' },
            ],
          },
        },
      }),
    },
  },
  {
    id: 'contact',
    category: 'قوائم وأزرار',
    name: 'بطاقة تواصل',
    icon: '📞',
    description: 'رقم، اتصال مباشر، رابط واتساب، ونسخ الرقم بضغطة.',
    patch: {
      trigger: 'تواصل',
      triggerType: 'contains',
      folder: 'قوائم',
      ...interactive('button_quick', {
        text: 'طرق التواصل معنا:\n📞 24996050662\nواتساب: نفس الرقم',
        entries: [
          { label: 'اتصل الآن', type: 'call', value: '24996050662' },
          { label: 'محادثة واتساب', type: 'url', value: 'https://wa.me/24996050662' },
          { label: 'نسخ الرقم', type: 'copy', value: '24996050662' },
        ],
      }),
    },
  },
  {
    id: 'hours',
    category: 'قوائم وأزرار',
    name: 'أوقات العمل',
    icon: '🕐',
    description: 'أوقات العمل مع زر نسخ العنوان.',
    patch: {
      trigger: 'الاوقات',
      triggerType: 'contains',
      folder: 'قوائم',
      ...interactive('button_quick', {
        text: '🕐 أوقات العمل:\nالسبت – الخميس: 9ص – 5م\nالجمعة: مغلق',
        entries: [
          { label: 'نسخ العنوان', type: 'copy', value: 'الخرطوم — شارع الجمهورية، مبنى 12' },
          { label: 'الموقع', type: 'url', value: 'https://maps.google.com' },
        ],
      }),
    },
  },
  {
    id: 'faq',
    category: 'دعم وخدمة',
    name: 'أسئلة شائعة (متعددة الخطوات)',
    icon: '🔁',
    description: '3 أسئلة، وكل سؤال يفتح جوابه بأزرار رجوع.',
    patch: {
      trigger: 'الاسئلة',
      triggerType: 'contains',
      folder: 'دعم',
      ...interactive('button_quick', {
        text: 'أكثر الأسئلة تكراراً — اختر سؤالك:',
        entries: [
          { label: 'التوصيل', type: 'quick', value: '', next: 'delivery' },
          { label: 'الدفع', type: 'quick', value: '', next: 'payment' },
          { label: 'الإرجاع', type: 'quick', value: '', next: 'refund' },
        ],
        steps: {
          delivery: { title: 'التوصيل', text: 'التوصيل داخل المدينة 24 ساعة، وخارجها 3 أيام.', entries: [{ label: 'رجوع للأسئلة', type: 'quick', value: '', next: '' }] },
          payment: { title: 'الدفع', text: 'نقبل الدفع عند الاستلام والتحويل البنكي.', entries: [{ label: 'رجوع للأسئلة', type: 'quick', value: '', next: '' }] },
          refund: { title: 'الإرجاع', text: 'الإرجاع خلال 7 أيام بشرط سلامة المنتج.', entries: [{ label: 'رجوع للأسئلة', type: 'quick', value: '', next: '' }] },
        },
      }),
    },
  },
  {
    id: 'order',
    category: 'مبيعات',
    name: 'خطوات طلب',
    icon: '🛒',
    description: 'اختيار الفئة ثم تأكيد الطلب بخطوتين.',
    patch: {
      trigger: 'طلب',
      triggerType: 'contains',
      folder: 'مبيعات',
      ...interactive('button_quick', {
        text: 'لنبدأ الطلب — اختر الفئة:',
        entries: [
          { label: 'عطور', type: 'quick', value: '', next: 'perfume' },
          { label: 'ملابس', type: 'quick', value: '', next: 'clothes' },
        ],
        steps: {
          perfume: { title: 'عطور', text: 'اختر الباقة:', entries: [{ label: 'الباقة الأساسية', type: 'quick', value: 'تم اختيار: الباقة الأساسية — أرسل اسمك وعنوانك.' }, { label: 'الباقة الكاملة', type: 'quick', value: 'تم اختيار: الباقة الكاملة — أرسل اسمك وعنوانك.' }] },
          clothes: { title: 'ملابس', text: 'اختر المقاس:', entries: [{ label: 'وسط', type: 'quick', value: 'تم اختيار مقاس وسط — أرسل اسمك وعنوانك.' }, { label: 'كبير', type: 'quick', value: 'تم اختيار مقاس كبير — أرسل اسمك وعنوانك.' }] },
        },
      }),
    },
  },
  {
    id: 'products',
    category: 'مبيعات',
    name: 'بطاقات منتجات',
    icon: '🃏',
    description: '3 بطاقات قابلة للتمرير — أضف صورها من المعرض.',
    patch: {
      trigger: 'المنتجات',
      triggerType: 'contains',
      folder: 'مبيعات',
      replyType: 'carousel',
      replyContent: JSON.stringify({
        caption: 'منتجاتنا المميزة ✨',
        footer: 'مرّر لرؤية المزيد',
        cards: [
          { title: 'المنتج الأول', body: 'وصف قصير للمنتج الأول.', buttons: [{ type: 'quick_reply', label: 'اطلب', value: 'تم اختيار المنتج الأول' }] },
          { title: 'المنتج الثاني', body: 'وصف قصير للمنتج الثاني.', buttons: [{ type: 'quick_reply', label: 'اطلب', value: 'تم اختيار المنتج الثاني' }] },
          { title: 'المنتج الثالث', body: 'وصف قصير للمنتج الثالث.', buttons: [{ type: 'quick_reply', label: 'اطلب', value: 'تم اختيار المنتج الثالث' }] },
        ],
      }),
    },
  },
  {
    id: 'welcome',
    category: 'ترحيب',
    name: 'ترحيب بالعضو',
    icon: '👋',
    description: 'رسالة ترحيب نصية بالمتغيرات — أضف صورة إن أردت.',
    patch: {
      trigger: 'مرحبا',
      triggerType: 'contains',
      folder: 'ترحيب',
      replyType: 'text',
      replyContent: 'أهلاً {name} 👋\nنحن سعداء بوجودك. اكتب «القائمة» لرؤية الخدمات.',
    },
  },
  {
    id: 'prices',
    category: 'مبيعات',
    name: 'قائمة أسعار',
    icon: '💵',
    description: 'قائمة منسدلة بالأسعار (حتى 9 خيارات).',
    patch: {
      trigger: 'الاسعار',
      triggerType: 'contains',
      folder: 'مبيعات',
      ...interactive('button_list', {
        text: 'اختر الخدمة لمعرفة السعر:',
        entries: [
          { label: 'تصميم شعار', type: 'quick', value: 'تصميم شعار: 150 دولار' },
          { label: 'موقع تعريفي', type: 'quick', value: 'موقع تعريفي: 400 دولار' },
          { label: 'متجر إلكتروني', type: 'quick', value: 'متجر إلكتروني: 900 دولار' },
        ],
      }),
    },
  },
  {
    id: 'ai',
    category: 'ذكاء وأتمتة',
    name: 'رد ذكي مختصر',
    icon: '✦',
    description: 'يمرر السؤال إلى الذكاء الاصطناعي مع تعليمات عربية واضحة.',
    patch: {
      trigger: 'اسألني', triggerType: 'contains', folder: 'ذكاء', replyType: 'ai',
      replyContent: 'أجب بالعربية باختصار وبأسلوب ودود. لا تذكر أنك نموذج ذكاء اصطناعي إلا إذا سُئلت مباشرة.',
    },
  },
  {
    id: 'reaction',
    category: 'تفاعل',
    name: 'تفاعل بإعجاب',
    icon: '❤️',
    description: 'يرسل تفاعلاً عند وصول المفتاح المطابق.',
    patch: { trigger: 'شكراً', triggerType: 'contains', folder: 'تفاعل', replyType: 'reaction', replyContent: '❤️' },
  },
  {
    id: 'rotating',
    category: 'نصوص متقدمة',
    name: 'رسائل متناوبة',
    icon: '🔄',
    description: 'يبدّل بين عدة رسائل في كل مرة.',
    patch: {
      trigger: 'متاح', triggerType: 'contains', folder: 'نصوص', replyType: 'rotating',
      replyContent: 'متاح الآن', rotatingMessages: ['نعم، الخدمة متاحة الآن ✅', 'أهلاً بك، يسعدنا خدمتك 🌟', 'تفضل، نحن جاهزون لمساعدتك.'],
    },
  },
  {
    id: 'morphing',
    category: 'نصوص متقدمة',
    name: 'رسالة تتطور',
    icon: '🪄',
    description: 'يُظهر رسالة ثم يعدّلها على مراحل.',
    patch: {
      trigger: 'جاري', triggerType: 'exact', folder: 'نصوص', replyType: 'morphing',
      replyContent: '⏳ جارٍ تجهيز طلبك…',
      morphEdits: [{ delaySeconds: 2, text: '✅ تم تجهيز طلبك.' }],
    },
  },
  {
    id: 'button_url',
    category: 'قوائم وأزرار',
    name: 'أزرار روابط',
    icon: '🔗',
    description: 'رسالة مع روابط خارجية واضحة وآمنة.',
    patch: {
      trigger: 'روابطنا', triggerType: 'contains', folder: 'قوائم', replyType: 'button_url',
      ...interactive('button_url', { text: 'تفضل بزيارة روابطنا:', entries: [
        { label: 'الموقع الإلكتروني', type: 'url', value: 'https://example.com' },
        { label: 'واتساب', type: 'url', value: 'https://wa.me/249000000000' },
      ] }),
    },
  },
  {
    id: 'button_list',
    category: 'قوائم وأزرار',
    name: 'قائمة خدمات',
    icon: '📋',
    description: 'قائمة خيارات كبيرة مناسبة للخدمات والأسعار.',
    patch: {
      trigger: 'الخدمات', triggerType: 'contains', folder: 'قوائم', replyType: 'button_list',
      ...interactive('button_list', { text: 'اختر الخدمة المطلوبة:', entries: [
        { label: 'الدعم الفني', value: 'سيتواصل معك فريق الدعم.' },
        { label: 'الأسعار', value: 'اكتب «الاسعار» لرؤية القائمة.' },
        { label: 'التواصل', value: 'اكتب «تواصل» لإظهار بيانات التواصل.' },
      ] }),
    },
  },
  {
    id: 'html_custom',
    category: 'تفاعل',
    name: 'واجهة HTML حرة',
    icon: '📄',
    description: 'تعرض أي كود HTML داخل نافذة واتساب بلا رابط — أزرار، نماذج، حسابات، واجهات.',
    patch: {
      trigger: 'واجهة', triggerType: 'exact', folder: 'واجهات', replyType: 'html',
      replyContent: '<div style="padding:18px;border-radius:16px;background:#141733;color:#f7f3e8;font-family:system-ui,sans-serif;text-align:center"><h2 style="margin:0 0 6px">مرحباً 👋</h2><p style="margin:0 0 14px;color:#b9bdd6;font-size:14px">هذه واجهة HTML تعمل داخل واتساب بلا رابط.</p><button onclick="this.textContent=\'تم الضغط ✅\';this.style.background=\'#2a9d68\'" style="border:0;border-radius:12px;padding:12px 22px;font-weight:800;background:#f4cf7a;color:#241a09;cursor:pointer">اضغط هنا</button></div>',
    },
  },
  {
    id: 'xo',
    category: 'ألعاب',
    name: 'لعبة XO',
    icon: '🎮',
    description: 'يبدأ لعبة XO برسالة مفتاح بسيطة.',
    patch: { trigger: 'xo', triggerType: 'exact', folder: 'ألعاب', replyType: 'xo', replyContent: '__xo_game__' },
  },
  {
    id: 'xo_ultra',
    category: 'ألعاب',
    name: 'XO ضد البوت',
    icon: '🤖',
    description: 'نسخة نافذة من XO ضد البوت مع رابط بديل.',
    patch: { trigger: 'لعبة', triggerType: 'exact', folder: 'ألعاب', replyType: 'xo_ultra', replyContent: '__xo_ultra__', xoFallbackEnabled: true, xoFallbackText: 'افتح اللعبة من هنا: _get' },
  },
  {
    id: 'xo_multi',
    category: 'ألعاب',
    name: 'XO بين شخصين',
    icon: '🆚',
    description: 'يدخل أول لاعبين يضغطان الزر في المجموعة.',
    patch: { trigger: 'تحدي', triggerType: 'exact', folder: 'ألعاب', replyType: 'xo_multi', replyContent: '__xo_multi__', xoFallbackEnabled: true, xoFallbackText: 'افتح اللعبة من هنا: _get' },
  },
  {
    id: 'ludo',
    category: 'ألعاب',
    name: 'لودو جماعية',
    icon: '🎲',
    description: 'لودو من لاعبين إلى أربعة لاعبين.',
    patch: { trigger: 'لودو', triggerType: 'exact', folder: 'ألعاب', replyType: 'ludo', replyContent: '__ludo__', xoFallbackEnabled: true, xoFallbackText: 'افتح اللعبة من هنا: _get' },
  },
  {
    id: 'image',
    category: 'وسائط',
    name: 'رد بصورة',
    icon: '🖼️',
    description: 'قالب صورة فارغ؛ اختر الملف من جهازك قبل الحفظ.',
    patch: { trigger: 'صورة', triggerType: 'exact', folder: 'وسائط', replyType: 'image', replyContent: '' },
  },
  {
    id: 'video',
    category: 'وسائط',
    name: 'رد بفيديو',
    icon: '🎬',
    description: 'قالب فيديو فارغ؛ اختر الملف من جهازك قبل الحفظ.',
    patch: { trigger: 'فيديو', triggerType: 'exact', folder: 'وسائط', replyType: 'video', replyContent: '' },
  },
  {
    id: 'audio',
    category: 'وسائط',
    name: 'رد بصوت',
    icon: '🎧',
    description: 'قالب صوت فارغ؛ اختر الملف من جهازك قبل الحفظ.',
    patch: { trigger: 'صوت', triggerType: 'exact', folder: 'وسائط', replyType: 'audio', replyContent: '' },
  },
  {
    id: 'document',
    category: 'وسائط',
    name: 'رد بملف',
    icon: '📎',
    description: 'قالب ملف فارغ؛ اختر المستند من جهازك قبل الحفظ.',
    patch: { trigger: 'ملف', triggerType: 'exact', folder: 'وسائط', replyType: 'document', replyContent: '' },
  },
  {
    id: 'sticker',
    category: 'وسائط',
    name: 'رد بملصق',
    icon: '✨',
    description: 'قالب ملصق WebP؛ اختر الملصق من جهازك قبل الحفظ.',
    patch: { trigger: 'ملصق', triggerType: 'exact', folder: 'وسائط', replyType: 'sticker', replyContent: '' },
  },
];

// نحافظ على ترتيب/واجهة القوالب القديمة للمستهلكين البرمجيين، بينما تطلب
// لوحة الويب explicitly كل القوالب عبر { all: true }.
const LEGACY_TEMPLATE_IDS = new Set(['menu', 'contact', 'hours', 'faq', 'order', 'products', 'welcome', 'prices']);
export function listTemplates({ all = false } = {}) {
  const source = all ? TEMPLATES : TEMPLATES.filter((template) => LEGACY_TEMPLATE_IDS.has(template.id));
  return source.map((template) => {
    const { id, name, icon, description, category = 'أخرى', patch } = template;
    return {
    id,
    name,
    icon,
    description,
    category,
    replyType: patch.replyType || 'text',
    trigger: patch.trigger || '',
    folder: patch.folder || '',
    };
  });
}

export function getTemplate(id) {
  const found = TEMPLATES.find((template) => template.id === String(id));
  if (!found) throw new Error('القالب غير موجود');
  return found;
}

/** يعيد نسخة قابلة للتعديل من القالب (بلا مراجع مشتركة). */
export function applyTemplate(id) {
  const template = getTemplate(id);
  return structuredClone(template.patch);
}

/** يتحقق أن القالب صالح فعلاً (يُستخدم في الاختبارات وعند إضافة قوالب جديدة). */
export function validateTemplate(id) {
  const patch = applyTemplate(id);
  if (['image', 'video', 'audio', 'document', 'sticker'].includes(patch.replyType)) {
    return { id, replyType: patch.replyType, requiresUpload: true };
  }
  if (patch.replyType === 'carousel') {
    const config = validateCarousel(patch.replyContent);
    return { id, replyType: 'carousel', cards: config.cards.length };
  }
  if (String(patch.replyType || '').startsWith('button_')) {
    const config = validateInteractiveConfig(patch.replyType, patch.replyContent);
    return {
      id,
      replyType: patch.replyType,
      entries: config.entries.length,
      steps: Object.keys(config.steps || {}).length,
    };
  }
  if (!String(patch.replyContent || '').trim()) throw new Error(`القالب ${id}: نص فارغ`);
  return { id, replyType: 'text', length: patch.replyContent.length };
}
