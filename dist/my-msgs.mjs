// dist/my-msgs.mjs — قسم رسائلي مفصول عن الحزمة الرئيسية

import {
  resolveActiveNumber,
  getNumberSettings,
  setNumberSettings,
} from './lib/number-profiles.mjs';
import { sortGroups, togglePinned, paginate, shortName, GROUP_PAGE_SIZE } from './lib/group-sort.mjs';
import { listPins, togglePin } from './lib/group-pins.mjs';
import { invalidateReactCopySettings, getRecentReactions, viewOnceCacheStats, persistentStoreStats, lastViewOnceMethod } from './react-copy.mjs';
import { keepaliveStats } from './lib/panel-keepalive.mjs';
import { preserveOfficialPairingCode, displayOfficialPairingCode } from './lib/pairing-code.mjs';

let _deps = {};

export function setDeps(d) { _deps = d; }
// Keep every secondary pairing surface consistent with WhatsApp's official
// eight-character code. The server stores the compact form; users see XXXX-XXXX.
export function normalizeWhatsAppPairingCode(raw) { return preserveOfficialPairingCode(raw); }
export function displayWhatsAppPairingCode(raw) { return displayOfficialPairingCode(raw); }


const DEFAULTS = {
  profilePicCmd: "/mg",
  exportMembersCmd: "/gm",
  copyCmd: "/copy",
  imgCmd: "/img",
  removeBgCmd: "/قص",
  removeBgEnabled: true,
  vidCmd: "/vid",
  tiktokCmd: "/tiktok",
  songCmd: "/song",
  aiCmd: "/ai",
  delCmd: "/del",
  aiImgCmd: "/\u0635\u0648\u0631\u0629",
  filmCmd: "/film",
  statusCopyCmd: "/\u062D\u0627\u0644\u0629",
  statusAutoSave: false,
  profilePicEnabled: true,
  exportMembersEnabled: true,
  copyEnabled: true,
  imgEnabled: true,
  vidEnabled: true,
  tiktokEnabled: true,
  songEnabled: true,
  aiEnabled: true,
  delEnabled: true,
  aiImgEnabled: true,
  filmEnabled: true,
  statusCopyEnabled: true,
  statusAutoSave: false,
  codEnabled: true,
  tagEnabled: false,
  tagCmd: "!tag",
  sttEnabled: true,
  sttCmd: "/\u0646\u0635",
  ttsEnabled: true,
  ttsCmd: "/\u0635\u0648\u062A",
  locateCmd: "/locate",
  locateEnabled: false,
  // [NUMBER-INFO v8.67.0] «معلومات الرقم»: أمر المالك يجلب الاسم والمعلومات
  numberInfoCmd: "/من",
  numberInfoEnabled: true,
  linkVideoEnabled: true,
  linkVideoGroupJid: null,
  linkVideoCmd: "/linkvideo",
  statusAutoSaveCmd: "/statusas",
  // ═══ [REACT-COPY v8.20.0] نسخ الرسائل بالتفاعل (إيموجي) من مجموعة إلى أخرى ═══
  reactCopyEnabled: false,
  reactCopyEmoji: "\uD83D\uDCCC", // 📌
  reactCopyFrom: null,            // مجموعة المصدر (null = أي مجموعة)
  reactCopyTo: null,              // مجموعة الهدف (مطلوبة للتشغيل)
  reactCopyViewOnce: false,       // [COPY-VIEWONCE v8.21.3] الافتراضي: تُنسخ الوسائط عادية (تُفتح دائماً)
  reactCopyAllSenders: false,     // false = تفاعل المالك فقط
  reactCopyDeleteOriginal: false, // [RC-UI v8.22.0] حذف الرسالة الأصلية بعد نسخها
};

export const COMMAND_CONTROL_FEATURES = [
  { id: "pic", name: "صورة البروفايل", commandKey: "profilePicCmd", defaultCommand: "/mg", enabledKey: "profilePicEnabled", defaultEnabled: true, help: "أرسل الكود لجلب صورة المحادثة، أو أضف me لتعيينها صورةً لحسابك." },
  { id: "gm", name: "تصدير الأعضاء", commandKey: "exportMembersCmd", defaultCommand: "/gm", enabledKey: "exportMembersEnabled", defaultEnabled: true, help: "أرسل الكود داخل مجموعة لتصدير أرقام أعضائها." },
  { id: "copy", name: "إعادة الإرسال", commandKey: "copyCmd", defaultCommand: "/copy", enabledKey: "copyEnabled", defaultEnabled: true, help: "ردّ على رسالة بالكود لإعادة إرسالها." },
  { id: "img", name: "بحث الصور", commandKey: "imgCmd", defaultCommand: "/img", enabledKey: "imgEnabled", defaultEnabled: true, help: "أرسل الكود ثم الموضوع والعدد، أو ردّ على صورة بالكود والعدد للبحث المشابه. الصورة تُرسل لخدمة Google Lens الخارجية، وقد يتعذر البحث إذا طلبت الخدمة تحققاً." },
  { id: "removebg", name: "إزالة خلفية الصورة", commandKey: "removeBgCmd", defaultCommand: "/قص", enabledKey: "removeBgEnabled", defaultEnabled: true, help: "ردّ على صورة بالكود أو أرسله في وصفها. تُعالج الصورة محلياً بنموذج Kitlibre؛ أول استخدام ينزّل ملفات النموذج." },
  { id: "vid", name: "تنزيل فيديو يوتيوب", commandKey: "vidCmd", defaultCommand: "/vid", enabledKey: "vidEnabled", defaultEnabled: true, help: "أرسل الكود ثم رابط الفيديو أو عبارة البحث." },
  { id: "linkvid", name: "تنزيل الفيديو من رابط", commandKey: "linkVideoCmd", defaultCommand: "/linkvideo", enabledKey: "linkVideoEnabled", defaultEnabled: true, help: "تُعالج الروابط تلقائياً في المجموعة المخصصة؛ هذا الكود لإدارة تشغيل الميزة فقط." },
  { id: "tiktok", name: "تيك توك", commandKey: "tiktokCmd", defaultCommand: "/tiktok", enabledKey: "tiktokEnabled", defaultEnabled: true, help: "أرسل الكود ثم عبارة البحث والعدد." },
  { id: "song", name: "تنزيل الأغاني", commandKey: "songCmd", defaultCommand: "/song", enabledKey: "songEnabled", defaultEnabled: true, help: "أرسل الكود ثم اسم الأغنية والعدد." },
  { id: "film", name: "تنزيل الأفلام", commandKey: "filmCmd", defaultCommand: "/film", enabledKey: "filmEnabled", defaultEnabled: true, help: "أرسل الكود ثم اسم الفيلم." },
  { id: "ai", name: "الذكاء الاصطناعي", commandKey: "aiCmd", defaultCommand: "/ai", enabledKey: "aiEnabled", defaultEnabled: true, help: "أرسل الكود ثم سؤالك." },
  { id: "aiimg", name: "توليد الصور", commandKey: "aiImgCmd", defaultCommand: "/صورة", enabledKey: "aiImgEnabled", defaultEnabled: true, help: "أرسل الكود ثم وصف الصورة." },
  { id: "del", name: "حذف الرسائل", commandKey: "delCmd", defaultCommand: "/del", enabledKey: "delEnabled", defaultEnabled: true, help: "أرسل الكود ثم عدد الرسائل التي تريد حذفها." },
  { id: "statuscp", name: "إرسال الحالة", commandKey: "statusCopyCmd", defaultCommand: "/حالة", enabledKey: "statusCopyEnabled", defaultEnabled: true, help: "ردّ على رسالة حالة بالكود لإرسالها في المحادثة." },
  { id: "statusas", name: "الحفظ التلقائي للحالات", commandKey: "statusAutoSaveCmd", defaultCommand: "/statusas", enabledKey: "statusAutoSave", defaultEnabled: false, help: "تُحفظ الحالات تلقائياً؛ هذا الكود لإدارة تشغيل الميزة فقط." },
  { id: "spam", name: "السبام أو التكرار", commandKey: "spamCmd", defaultCommand: "!sp", enabledKey: "spamEnabled", defaultEnabled: false, help: "أرسل الكود ثم العدد والنص؛ حتى 100 رسالة تُرسل فوراً في ثوانٍ معدودة." },
  { id: "translate", name: "الترجمة", commandKey: "translateCmd", defaultCommand: "!tr", enabledKey: "translateEnabled", defaultEnabled: false, help: "أرسل الكود ثم النص، أو رمز اللغة ثم النص." },
  { id: "joke", name: "النكتة", commandKey: "jokeCmd", defaultCommand: "!joke", enabledKey: "jokeEnabled", defaultEnabled: false, help: "أرسل الكود لجلب نكتة." },
  { id: "wiki", name: "ويكيبيديا", commandKey: "wikiCmd", defaultCommand: "!wiki", enabledKey: "wikiEnabled", defaultEnabled: false, help: "أرسل الكود ثم الموضوع." },
  { id: "sticker", name: "الملصقات", commandKey: "stickerCmd", defaultCommand: "!sticker", enabledKey: "stickerEnabled", defaultEnabled: false, help: "ردّ على صورة بالكود لتحويلها إلى ملصق، أو أرسل الكود مع موضوع." },
  { id: "numberinfo", name: "معلومات الرقم", commandKey: "numberInfoCmd", defaultCommand: "/من", enabledKey: "numberInfoEnabled", defaultEnabled: true, help: "أرسل الكود ثم الرقم مع رمز الدولة (أو 09…) ليأتيك الاسم من جهات اتصالك وواتساب وتروكولر مع الدولة ونوع الخط ونسبة الثقة. اربط حساب تروكولر من قسم رسائلي في الويب آب." },
  { id: "locate", name: "تتبع الموقع", commandKey: "locateCmd", defaultCommand: "/locate", enabledKey: "locateEnabled", defaultEnabled: false, help: "أرسل الكود ثم رقم الهاتف مع رمز الدولة." },
  { id: "audiosticker", name: "ملصق بصوت", commandKey: "audioStickerCmd", defaultCommand: "!as", enabledKey: "audioStickerEnabled", defaultEnabled: false, help: "ردّ على صوت بالأمر لحفظه كصوت للمحادثة، ثم أرسل الأمر مع ملصق/صورة/فيديو ليُرسل كملصق بصوت." },
  { id: "cod", name: "ربط رقم واتساب", commandKey: "codCmd", defaultCommand: "/cod", enabledKey: "codEnabled", defaultEnabled: true, help: "أرسل الكود ثم الرقم المطلوب ربطه." },
  { id: "stt", name: "تحويل الصوت إلى نص", commandKey: "sttCmd", defaultCommand: "/نص", enabledKey: "sttEnabled", defaultEnabled: true, help: "ردّ على رسالة صوتية بالكود لتفريغها نصاً." },
  { id: "tts", name: "تحويل النص إلى صوت", commandKey: "ttsCmd", defaultCommand: "/صوت", enabledKey: "ttsEnabled", defaultEnabled: true, help: "أرسل الكود ثم النص لتحويله إلى صوت." },
];

export function getMyMsgsSettings(user) {
  // حاول القراءة من إعدادات الرقم النشط أولًا
  const activeNum = resolveActiveNumber(user);
  if (activeNum) {
    const numSettings = getNumberSettings(user, activeNum);
    if (numSettings !== null) {
      return { ...DEFAULTS, ...numSettings };
    }
    // الرقم موجود لكن إعداداته فارغة:
    // ترحيل لمرة واحدة — انقل الإعدادات العامة القديمة للرقم ثم احذفها
    // (نتحقق أن myMsgsSettings ليست فارغة كي لا يُعاد الترحيل)
    const legacy = user.myMsgsSettings;
    if (legacy && typeof legacy === 'object' && Object.keys(legacy).length > 0) {
      setNumberSettings(user, activeNum, legacy);
      // ضع {} لتعطيل إعادة الترحيل مستقبلاً (لن يحمل بعد الآن قيمًا)
      user.myMsgsSettings = {};
      try {
        _deps.saveUser(user.telegramId, {
          whatsappNumbers: user.whatsappNumbers,
          myMsgsSettings: {},
        });
      } catch {}
      return { ...DEFAULTS, ...legacy };
    }
  }
  // Fallback: لا رقم نشط أو لا رقم مربوط → إعدادات افتراضية فقط
  return { ...DEFAULTS };
}

/**
 * [HOTFIX-MULTINUM] اقرأ إعدادات "رسائلي" لرقم مُحدَّد صراحةً بدل الاعتماد على
 * "الرقم النشط" العالمي في تيليجرام — يُستخدم عند معالجة رسالة واردة فعلياً على
 * سوكت رقم بعينه، حتى لا يُستبدَل سلوك الرقم الأول بإعدادات آخر رقم رُبط.
 */
export function getMyMsgsSettingsForNumber(user, phoneNumber) {
  if (!phoneNumber) return { ...DEFAULTS };
  const numSettings = getNumberSettings(user, phoneNumber);
  if (numSettings !== null) {
    return { ...DEFAULTS, ...numSettings };
  }
  // ترحيل لمرة واحدة من الإعدادات العامة القديمة — فقط إذا هذا هو الرقم الوحيد المرتبط
  // (تجنّباً لنسخ إعدادات رقم على رقم آخر خطأً عند وجود أرقام متعددة)
  const nums = user.whatsappNumbers || [];
  if (nums.length === 1 && nums[0].number === phoneNumber) {
    const legacy = user.myMsgsSettings;
    if (legacy && typeof legacy === 'object' && Object.keys(legacy).length > 0) {
      setNumberSettings(user, phoneNumber, legacy);
      user.myMsgsSettings = {};
      try {
        _deps.saveUser(user.telegramId, {
          whatsappNumbers: user.whatsappNumbers,
          myMsgsSettings: {},
        });
      } catch {}
      return { ...DEFAULTS, ...legacy };
    }
  }
  return { ...DEFAULTS };
}

export function saveMyMsgsSettings(userId, settings) {
  const user = _deps.getUser(userId);
  const updated = { ...getMyMsgsSettings(user), ...settings };
  const activeNum = resolveActiveNumber(user);
  if (activeNum) {
    // تحقق أن الرقم النشط موجود فعلاً في المصفوفة قبل الحفظ
    const entry = (user.whatsappNumbers || []).find(n => n.number === activeNum);
    if (entry) {
      setNumberSettings(user, activeNum, updated);
      _deps.saveUser(userId, { whatsappNumbers: user.whatsappNumbers });
      return updated;
    }
    // الرقم النشط لم يُعد صالحًا (حُذف بعد الاختيار) → Fallback آمن
  }
  // Fallback: لا رقم نشط أو لا رقم صالح → تجاهل الحفظ بدل الضياع الصامت
  // (في حالة غير متوقعة فقط)
  return updated;
}

export function saveMyMsgsSettingsForNumber(userId, phoneNumber, settings) {
  const user = _deps.getUser(userId);
  if (!user || !phoneNumber) return null;
  const entry = (user.whatsappNumbers || []).find((n) => n.number === phoneNumber);
  if (!entry) return null;
  const updated = { ...getMyMsgsSettingsForNumber(user, phoneNumber), ...settings };
  setNumberSettings(user, phoneNumber, updated);
  _deps.saveUser(userId, { whatsappNumbers: user.whatsappNumbers });
  try { invalidateReactCopySettings(userId); } catch { } // [EMOJI-FIX v8.21.3] لا ينتظر 15 ثانية بعد التعديل
  return updated;
}

function commandValue(feature, settings) {
  return String(settings?.[feature.commandKey] || feature.defaultCommand).trim();
}

function featureEnabled(feature, settings) {
  const value = settings?.[feature.enabledKey];
  return value === undefined || value === null ? feature.defaultEnabled : Boolean(value);
}

export function normalizeMyMsgsCommandCode(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /\s/u.test(raw)) {
    throw new Error("اكتب كوداً واحداً بلا مسافات، مثل nc أو /nc");
  }
  const normalized = /^[!/]/u.test(raw) ? raw : `/${raw}`;
  if (!/^[/!][\p{L}\p{N}_-]{1,30}$/u.test(normalized)) {
    throw new Error("الكود غير صالح؛ استخدم حروفاً أو أرقاماً أو _ أو -");
  }
  if (normalized.toLocaleLowerCase() === "/help") {
    throw new Error("الكود /help محجوز لعرض قائمة جميع الميزات");
  }
  return normalized;
}

function commandComparisonKey(value) {
  const raw = String(value || "").trim().toLocaleLowerCase();
  return /^[!/]/u.test(raw) ? raw : `/${raw}`;
}

export function myMsgsCommandHelpText(settings = {}) {
  const rows = COMMAND_CONTROL_FEATURES.map((feature) => {
    const state = featureEnabled(feature, settings) ? "✅ مفعّلة" : "⛔ معطّلة";
    return `${state} — ${feature.name}: ${commandValue(feature, settings)}`;
  });
  const customCodes = Array.isArray(settings.customCodes) ? settings.customCodes : [];
  for (const code of customCodes.slice(0, 20)) {
    if (!code?.trigger) continue;
    rows.push(`${code.enabled === false ? "⛔ معطّل" : "✅ مفعّل"} — ردّ تلقائي: ${String(code.trigger).slice(0, 60)}`);
  }
  if (customCodes.length > 20) rows.push(`… و${customCodes.length - 20} كوداً مخصصاً إضافياً`);
  return [
    "📋 أكواد ميزات رسائلي وحالتها:",
    ...rows,
    "",
    "إدارة أي ميزة من واتساب:",
    "الكود on — تشغيل الميزة",
    "الكود off — إيقاف الميزة (ويُقبل of أيضاً)",
    "الكود help — شرح الميزة",
    "الكود cod nc — تغيير الكود إلى /nc",
    "/help — عرض هذه القائمة كاملة",
  ].join("\n");
}

export function parseMyMsgsCommandControl(text, settings = {}) {
  const input = String(text || "").trim();
  if (input.toLocaleLowerCase() === "/help") return { type: "all-help" };
  const match = input.match(/^(\S+)(?:\s+([\s\S]*))?$/u);
  if (!match) return null;
  const [, incomingCommand, rawArgs = ""] = match;

  for (const feature of COMMAND_CONTROL_FEATURES) {
    if (incomingCommand.toLocaleLowerCase() !== commandValue(feature, settings).toLocaleLowerCase()) continue;
    const args = rawArgs.trim().split(/\s+/u).filter(Boolean);
    if (!args.length) return null;
    const action = args[0].toLocaleLowerCase();
    if (action === "help" || action === "شرح") return { type: "feature-help", feature };
    if (action === "on" || action === "تشغيل") {
      return args.length === 1
        ? { type: "toggle", feature, enabled: true }
        : { type: "usage-error", feature };
    }
    if (action === "off" || action === "of" || action === "قفل" || action === "إيقاف") {
      return args.length === 1
        ? { type: "toggle", feature, enabled: false }
        : { type: "usage-error", feature };
    }
    if (action === "cod" || action === "code" || action === "كود") {
      return args.length === 2
        ? { type: "change-code", feature, newCode: args[1] }
        : { type: "usage-error", feature };
    }
    return null;
  }
  return null;
}

export function handleMyMsgsCommandControl(userId, phoneNumber, text, settings = {}) {
  const request = parseMyMsgsCommandControl(text, settings);
  if (!request) return null;
  if (request.type === "all-help") return myMsgsCommandHelpText(settings);

  const { feature } = request;
  const currentCode = commandValue(feature, settings);
  const currentState = featureEnabled(feature, settings) ? "مفعّلة" : "معطّلة";
  if (request.type === "feature-help") {
    return [
      `ℹ️ ${feature.name}`,
      `الكود الحالي: ${currentCode}`,
      `الحالة: ${currentState}`,
      feature.help,
      `إدارة الميزة: ${currentCode} on | off | help`,
      `تغيير الكود: ${currentCode} cod <كود جديد>`,
      "الكود الجديد بلا / يتحول تلقائياً إلى كود يبدأ بـ /",
    ].join("\n");
  }
  if (request.type === "usage-error") {
    return `طريقة الاستخدام:\n${currentCode} on\n${currentCode} off\n${currentCode} help\n${currentCode} cod <كود جديد>`;
  }
  if (request.type === "change-code") {
    let newCode;
    try {
      newCode = normalizeMyMsgsCommandCode(request.newCode);
    } catch (error) {
      return error.message;
    }
    const newKey = commandComparisonKey(newCode);
    const conflict = COMMAND_CONTROL_FEATURES.find(
      (candidate) => candidate.id !== feature.id && commandComparisonKey(commandValue(candidate, settings)) === newKey
    );
    if (conflict) return `هذا الكود مستخدم لميزة «${conflict.name}». اختر كوداً آخر.`;
    try {
      const updated = saveMyMsgsSettingsForNumber(userId, phoneNumber, { [feature.commandKey]: newCode });
      if (!updated) return "تعذر حفظ الكود لهذا الرقم؛ تأكد من أن الرقم مرتبط بالحساب.";
      return `✅ تم تغيير كود ${feature.name} إلى ${newCode}`;
    } catch {
      return "تعذر حفظ الكود الآن؛ أعد المحاولة.";
    }
  }
  if (request.type === "toggle") {
    try {
      const updated = saveMyMsgsSettingsForNumber(userId, phoneNumber, { [feature.enabledKey]: request.enabled });
      if (!updated) return "تعذر حفظ الحالة لهذا الرقم؛ تأكد من أن الرقم مرتبط بالحساب.";
      return `${request.enabled ? "✅ تم تشغيل" : "⛔ تم إيقاف"} ${feature.name} — الكود: ${currentCode}`;
    } catch {
      return "تعذر حفظ حالة الميزة الآن؛ أعد المحاولة.";
    }
  }
  return null;
}

export function myMsgsMenuKeyboard(s) {
  const f = (en, name, cd) => ({ text: `${en ? "\uD83D\uDFE2" : "\uD83D\uDD34"} ${name}`, callback_data: cd });
  return {
    inline_keyboard: [
      [f(s.profilePicEnabled, "\uD83D\uDCF8 \u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644", "mymsgs_show_pic"), f(s.exportMembersEnabled, "\uD83D\uDC65 \u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621", "mymsgs_show_gm")],
      [f(s.copyEnabled, "\uD83D\uDD04 \u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644", "mymsgs_show_copy"), f(s.imgEnabled, "\uD83D\uDDBC\uFE0F \u0628\u062D\u062B \u0635\u0648\u0631", "mymsgs_show_img")],
      [f(s.removeBgEnabled !== false, "✂️ إزالة خلفية الصورة", "mymsgs_show_removebg")],
      [f(s.vidEnabled, "\uD83C\uDFAC \u0641\u064A\u062F\u064A\u0648 \u064A\u0648\u062A\u064A\u0648\u0628", "mymsgs_show_vid"), f(s.tiktokEnabled, "\uD83D\uDCF1 \u062A\u064A\u0643 \u062A\u0648\u0643", "mymsgs_show_tiktok")],
      [f(s.reactCopyEnabled ?? false, "\uD83D\uDCE5 \u0646\u0633\u062E \u0628\u0627\u0644\u062A\u0641\u0627\u0639\u0644 (\u0625\u064A\u0645\u0648\u062C\u064A)", "mymsgs_show_reactcopy")],
      [f(s.linkVideoEnabled, "تنزيل فيديوهات من رابط", "mymsgs_show_linkvid")],
      [f(s.songEnabled, "\uD83C\uDFB5 \u0623\u063A\u0627\u0646\u064A", "mymsgs_show_song"), f(s.filmEnabled, "\uD83C\uDFA5 \u062A\u0646\u0632\u064A\u0644 \u0641\u064A\u0644\u0645", "mymsgs_show_film")],
      [f(s.aiEnabled, "\uD83E\uDD16 \u0630\u0643\u0627\u0621 \u0627\u0635\u0637\u0646\u0627\u0639\u064A", "mymsgs_show_ai"), f(s.aiImgEnabled, "\uD83C\uDFA8 \u062A\u0648\u0644\u064A\u062F \u0635\u0648\u0631\u0629 AI", "mymsgs_show_aiimg")],
      [f(s.delEnabled, "\uD83D\uDDD1\uFE0F \u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644", "mymsgs_show_del"), f(s.statusCopyEnabled, "\uD83D\uDCF2 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629", "mymsgs_show_statuscp")],
      [f(s.statusAutoSave ?? false, "\uD83D\uDCBE \u062D\u0641\u0638 \u062A\u0644\u0642\u0627\u0626\u064A \u0644\u0644\u062D\u0627\u0644\u0627\u062A", "mymsgs_show_statusas")],
      [f(s.spamEnabled ?? false, "\uD83D\uDCA3 \u0633\u0628\u0627\u0645/\u0641\u0644\u0648\u062F", "mymsgs_show_spam")],
      [f(s.translateEnabled ?? false, "\uD83C\uDF10 \u062A\u0631\u062C\u0645\u0629", "mymsgs_show_translate"), f(s.jokeEnabled ?? false, "\uD83D\uDE02 \u0646\u0643\u062A\u0629", "mymsgs_show_joke")],
      [f(s.wikiEnabled ?? false, "\uD83D\uDCDA \u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627", "mymsgs_show_wiki")],
      [f(s.stickerEnabled ?? false, "\uD83C\uDFAD \u0633\u062A\u064A\u0643\u0631", "mymsgs_show_sticker"), f(s.audioStickerEnabled ?? false, "\uD83C\uDFB5 \u0645\u0644\u0635\u0642 \u0628\u0635\u0648\u062A", "mymsgs_show_audiost")],
      [f(s.locateEnabled ?? false, "\uD83D\uDD75\uFE0F \u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639", "mymsgs_show_locate"), f(s.sttEnabled ?? true, "\uD83C\uDFA4 \u0635\u0648\u062A\u2190\u0646\u0635", "mymsgs_show_stt")],
      [f(s.ttsEnabled ?? true, "\uD83D\uDD0A \u0646\u0635\u2190\u0635\u0648\u062A", "mymsgs_show_tts"), { text: "\uD83D\uDCCC \u0627\u0644\u0645\u064A\u0632\u0627\u062A \u0643\u0644\u0647\u0627", callback_data: "menu_mymsgs" }],
      [{ text: "\uD83D\uDCD8 \u0627\u0644\u0623\u0643\u0648\u0627\u062F \u0627\u0644\u0645\u0633\u0627\u0639\u062F\u0629", callback_data: "mymsgs_show_help" }],
      [{ text: "\u{1F517} \u0631\u0645\u0632 \u0631\u0628\u0637 \u0631\u0642\u0645", callback_data: "mymsgs_show_codes" }],
      [{ text: "\u{1F512} \u0623\u062F\u0627\u0629 \u0627\u0644\u0645\u0637\u0648\u0631: \u0645\u0648\u0627\u0642\u0639 \u0645\u0624\u0642\u062A\u0629", callback_data: "mymsgs_show_sitegen" }],
      [{ text: "\u{1F517} \u0631\u0645\u0632 \u0631\u0628\u0637 \u0631\u0642\u0645", callback_data: "mymsgs_show_cod" }, { text: "\uD83C\uDFE0 \u0627\u0644\u0631\u0626\u064A\u0633\u064A\u0629", callback_data: "home" }]
    ]
  };
}

export function myMsgsFeatureSubMenu(s, feature) {
  const map = {
    pic:      { en: s.profilePicEnabled,         cmd: s.profilePicCmd,    name: "\uD83D\uDCF8 \u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644",   tog: "mymsgs_toggle_pic",       edit: "mymsgs_edit_pic_cmd" },
    gm:       { en: s.exportMembersEnabled,       cmd: s.exportMembersCmd, name: "\uD83D\uDC65 \u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621",    tog: "mymsgs_toggle_gm",        edit: "mymsgs_edit_gm_cmd" },
    copy:     { en: s.copyEnabled,               cmd: s.copyCmd,          name: "\uD83D\uDD04 \u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644",    tog: "mymsgs_toggle_copy",      edit: "mymsgs_edit_copy_cmd" },
    img:      { en: s.imgEnabled,                cmd: s.imgCmd,           name: "\uD83D\uDDBC\uFE0F \u0628\u062D\u062B \u0635\u0648\u0631",          tog: "mymsgs_toggle_img",       edit: "mymsgs_edit_img_cmd" },
    removebg: { en: s.removeBgEnabled !== false, cmd: s.removeBgCmd || "/قص", name: "✂️ إزالة خلفية الصورة", tog: "mymsgs_toggle_removebg", edit: "mymsgs_edit_removebg_cmd" },
    vid:      { en: s.vidEnabled,                cmd: s.vidCmd,           name: "\uD83C\uDFAC \u0641\u064A\u062F\u064A\u0648 \u064A\u0648\u062A\u064A\u0648\u0628",     tog: "mymsgs_toggle_vid",       edit: "mymsgs_edit_vid_cmd" },
    linkvid:  { en: s.linkVideoEnabled,           cmd: null,                name: "تنزيل فيديوهات من رابط",                       tog: "mymsgs_toggle_linkvid",    edit: null },
    tiktok:   { en: s.tiktokEnabled,             cmd: s.tiktokCmd,        name: "\uD83D\uDCF1 \u062A\u064A\u0643 \u062A\u0648\u0643",           tog: "mymsgs_toggle_tiktok",    edit: "mymsgs_edit_tiktok_cmd" },
    song:     { en: s.songEnabled,               cmd: s.songCmd,          name: "\uD83C\uDFB5 \u0623\u063A\u0627\u0646\u064A",             tog: "mymsgs_toggle_song",      edit: "mymsgs_edit_song_cmd" },
    film:     { en: s.filmEnabled,               cmd: s.filmCmd,          name: "\uD83C\uDFA5 \u062A\u0646\u0632\u064A\u0644 \u0641\u064A\u0644\u0645",       tog: "mymsgs_toggle_film",      edit: "mymsgs_edit_film_cmd" },
    ai:       { en: s.aiEnabled,                 cmd: s.aiCmd,            name: "\uD83E\uDD16 \u0630\u0643\u0627\u0621 \u0627\u0635\u0637\u0646\u0627\u0639\u064A",     tog: "mymsgs_toggle_ai",        edit: "mymsgs_edit_ai_cmd" },
    aiimg:    { en: s.aiImgEnabled,              cmd: s.aiImgCmd,         name: "\uD83C\uDFA8 \u062A\u0648\u0644\u064A\u062F \u0635\u0648\u0631\u0629 AI",    tog: "mymsgs_toggle_aiimg",     edit: "mymsgs_edit_aiimg_cmd" },
    del:      { en: s.delEnabled,                cmd: s.delCmd,           name: "\uD83D\uDDD1\uFE0F \u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644",      tog: "mymsgs_toggle_del",       edit: "mymsgs_edit_del_cmd" },
    statuscp: { en: s.statusCopyEnabled,         cmd: s.statusCopyCmd,    name: "\uD83D\uDCF2 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629",     tog: "mymsgs_toggle_statuscp",  edit: "mymsgs_edit_statuscp_cmd" },
    statusas: { en: s.statusAutoSave ?? false,   cmd: null,               name: "\uD83D\uDCBE \u062D\u0641\u0638 \u062A\u0644\u0642\u0627\u0626\u064A \u0644\u0644\u062D\u0627\u0644\u0627\u062A", tog: "mymsgs_toggle_statusas",  edit: null },
    spam:     { en: s.spamEnabled ?? false,      cmd: s.spamCmd ?? "!sp", name: "\uD83D\uDCA3 \u0633\u0628\u0627\u0645/\u0641\u0644\u0648\u062F",         tog: "mymsgs_toggle_spam",      edit: "mymsgs_edit_spam_cmd" },
    translate:{ en: s.translateEnabled ?? false, cmd: s.translateCmd ?? "!tr",name: "\uD83C\uDF10 \u062A\u0631\u062C\u0645\u0629",             tog: "mymsgs_toggle_translate", edit: "mymsgs_edit_translate_cmd" },
    joke:     { en: s.jokeEnabled ?? false,      cmd: s.jokeCmd ?? "!joke",name: "\uD83D\uDE02 \u0646\u0643\u062A\u0629",              tog: "mymsgs_toggle_joke",      edit: "mymsgs_edit_joke_cmd" },
    wiki:     { en: s.wikiEnabled ?? false,      cmd: s.wikiCmd ?? "!wiki",name: "\uD83D\uDCDA \u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627",         tog: "mymsgs_toggle_wiki",      edit: "mymsgs_edit_wiki_cmd" },
    sticker:  { en: s.stickerEnabled ?? false,   cmd: s.stickerCmd ?? "!sticker",name: "\uD83C\uDFAD \u0633\u062A\u064A\u0643\u0631",             tog: "mymsgs_toggle_sticker",   edit: "mymsgs_edit_sticker_cmd" },
    locate:   { en: s.locateEnabled ?? false,   cmd: s.locateCmd ?? "/locate", name: "\uD83D\uDD75\uFE0F \u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639", tog: "mymsgs_toggle_locate", edit: "mymsgs_edit_locate_cmd" },
    cod:      { en: s.codEnabled !== false,      cmd: s.codCmd ?? "/cod",  name: "\uD83D\uDD17 \u0631\u0628\u0637 \u0631\u0642\u0645",                tog: "mymsgs_toggle_cod",       edit: "mymsgs_edit_cod_cmd" },
    audiosticker: { en: s.audioStickerEnabled ?? false, cmd: s.audioStickerCmd ?? "!as", name: "\uD83C\uDFB5 \u0645\u0644\u0635\u0642 \u0628\u0635\u0648\u062A", tog: "mymsgs_toggle_audiosticker", edit: "mymsgs_edit_audiosticker_cmd" },
  // [STICKER v8.61.0] مدة الملصق المتحرك (فيديو) — 3 إلى 15 ثانية
  stickerMins: Math.max(3, Math.min(15, Number(s.stickerMins) || 10)),
    stt:      { en: s.sttEnabled ?? true,        cmd: s.sttCmd ?? "/\u0646\u0635", name: "\uD83C\uDFA4 \u0635\u0648\u062A\u2190\u0646\u0635 (\u062A\u0641\u0631\u064A\u063A)", tog: "mymsgs_toggle_stt", edit: "mymsgs_edit_stt_cmd" },
    tts:      { en: s.ttsEnabled ?? true,        cmd: s.ttsCmd ?? "/\u0635\u0648\u062A", name: "\uD83D\uDD0A \u0646\u0635\u2190\u0635\u0648\u062A (\u0646\u0637\u0642)", tog: "mymsgs_toggle_tts", edit: "mymsgs_edit_tts_cmd" },
  };
  const feat = map[feature];
  if (!feat) return null;
  // [FIX-DESCRIPTIONS] وصف تفصيلي يوضح كيفية استخدام كل ميزة
  const _featureDescs = {
    removebg: `رد على صورة بالأمر ${feat.cmd} أو أرسل الصورة مع الأمر في وصفها. تُرسل الصورة لخدمة Pixelcut الخارجية وتعود كملف PNG شفاف.`,
    pic:      `\uD83D\uDCCC *\u0637\u0631\u064A\u0642\u0629 \u0627\u0644\u0627\u0633\u062A\u062E\u062F\u0627\u0645:*\n\u2022 \`${feat.cmd} me\` \u0641\u064A \u0627\u0644\u0645\u062D\u0627\u062F\u062B\u0629 \u064A\u062C\u0639\u0644 \u0635\u0648\u0631\u0629 \u0627\u0644\u0645\u062D\u0627\u062F\u062B\u0629 \u0635\u0648\u0631\u0629\u064B \u0644\u062D\u0633\u0627\u0628\u0643 \u0627\u0644\u0645\u0631\u062A\u0628\u0637.\n\u2022 \`${feat.cmd} +966501234567 me\` \u064A\u062C\u0639\u0644 \u0635\u0648\u0631\u0629 \u0647\u0630\u0627 \u0627\u0644\u0631\u0642\u0645 \u0635\u0648\u0631\u0629\u064B \u0644\u062D\u0633\u0627\u0628\u0643.\n\u2022 \u064A\u0645\u0643\u0646 \u0623\u064A\u0636\u0627\u064B \u062C\u0644\u0628 \u0635\u0648\u0631\u0629 \u0634\u062E\u0635 \u0628\u0625\u0631\u0633\u0627\u0644 \u0631\u0642\u0645\u0647 \u0628\u062F\u0648\u0646 \`me\`.`,
    gm:       `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd}\` \u062F\u0627\u062E\u0644 \u0645\u062C\u0645\u0648\u0639\u0629 \u0644\u062A\u0635\u062F\u064A\u0631 \u0623\u0631\u0642\u0627\u0645 \u062C\u0645\u064A\u0639 \u0627\u0644\u0623\u0639\u0636\u0627\u0621 \u0643\u0645\u0644\u0641 \u0646\u0635\u064A.`,
    copy:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0631\u062F \u0639\u0644\u0649 \u0623\u064A \u0631\u0633\u0627\u0644\u0629 \u0628\u0640 \`${feat.cmd}\` \u0644\u0625\u0639\u0627\u062F\u0629 \u0625\u0631\u0633\u0627\u0644\u0647\u0627 \u0628\u062F\u0648\u0646 \u0639\u0644\u0627\u0645\u0629 "\u0645\u062D\u0648\u0651\u0644\u0629 \u0645\u0646".`,
    img:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0643\u0644\u0645\u0629 \u0639\u062F\u062F\` \u0644\u0644\u0628\u062D\u062B \u0639\u0646 \u0635\u0648\u0631.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0642\u0637\u0637 5\``,
    vid:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0643\u0644\u0645\u0629 \u0639\u062F\u062F\` \u0644\u062A\u0646\u0632\u064A\u0644 \u0641\u064A\u062F\u064A\u0648\u0647\u0627\u062A \u064A\u0648\u062A\u064A\u0648\u0628.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0642\u0637\u0629 2\``,
    linkvid:  `\u0623\u0631\u0633\u0644 \u0631\u0627\u0628\u0637 \u0641\u064A\u062F\u064A\u0648 \u0645\u062F\u0639\u0648\u0645\u0627\u064B \u0641\u064A \u0646\u0641\u0633 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629 \u0628\u0639\u062F \u062A\u062B\u0628\u064A\u062A\u0647\u0627 \u0628\u0627\u0644\u0623\u0645\u0631:\n\`/تعيين_مجموعة_الفيديو\`\n\u064A\u062C\u0628 \u0623\u0646 \u064A\u0643\u0648\u0646 \u0627\u0644\u0631\u0642\u0645 \u0627\u0644\u0645\u0631\u0628\u0648\u0637 \u0647\u0648 \u0627\u0644\u0639\u0636\u0648 \u0627\u0644\u0648\u062D\u064A\u062F \u0641\u064A \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629. \u0633\u064A\u0639\u0645\u0644 \u0627\u0644\u062A\u0646\u0632\u064A\u0644 \u0641\u0642\u0637 \u0641\u064A \u062A\u0644\u0643 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629 \u0648\u0645\u0646 \u0627\u0644\u0631\u0648\u0627\u0628\u0637 \u0627\u0644\u0645\u0633\u0645\u0648\u062D\u0629.`,
    tiktok:   `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0643\u0644\u0645\u0629 \u0639\u062F\u062F\` \u0644\u062A\u0646\u0632\u064A\u0644 \u0641\u064A\u062F\u064A\u0648\u0647\u0627\u062A \u062A\u064A\u0643 \u062A\u0648\u0643 (\u062D\u062A\u0649 20).\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0636\u062D\u0643 3\``,
    song:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0627\u0633\u0645 \u0639\u062F\u062F\` \u0644\u062A\u0646\u0632\u064A\u0644 \u0623\u063A\u0627\u0646\u064A.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0641\u064A\u0631\u0648\u0632 2\``,
    film:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0627\u0633\u0645 \u0627\u0644\u0641\u064A\u0644\u0645\` \u0644\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u0644\u0645 \u0645\u0646 \u064A\u0648\u062A\u064A\u0648\u0628.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} inception\``,
    ai:       `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0633\u0624\u0627\u0644\u0643\` \u0644\u0644\u062D\u0635\u0648\u0644 \u0639\u0644\u0649 \u0631\u062F \u0645\u0646 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0645\u0627 \u0647\u064A \u0639\u0627\u0635\u0645\u0629 \u0641\u0631\u0646\u0633\u0627\u061F\``,
    aiimg:    `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0648\u0635\u0641 \u0627\u0644\u0635\u0648\u0631\u0629\` \u0644\u062A\u0648\u0644\u064A\u062F \u0635\u0648\u0631\u0629 \u0628\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u063A\u0631\u0648\u0628 \u0634\u0645\u0633 \u0641\u0648\u0642 \u0627\u0644\u062C\u0628\u0627\u0644\``,
    del:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0639\u062F\u062F\` \u0644\u062D\u0630\u0641 \u0622\u062E\u0631 N \u0631\u0633\u0627\u0644\u0629 \u0623\u0631\u0633\u0644\u062A\u0647\u0627 \u0644\u0644\u062C\u0645\u064A\u0639.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} 5\` \u064A\u062D\u0630\u0641 \u0622\u062E\u0631 5 \u0631\u0633\u0627\u0626\u0644.`,
    statuscp: `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0631\u062F \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u062D\u0627\u0644\u0629 (status) \u0628\u0640 \`${feat.cmd}\` \u0644\u0625\u0639\u0627\u062F\u0629 \u0625\u0631\u0633\u0627\u0644\u0647\u0627 \u0641\u064A \u0627\u0644\u0645\u062D\u0627\u062F\u062B\u0629.`,
    spam:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0639\u062F\u062F \u0646\u0635\` \u0644\u0625\u0631\u0633\u0627\u0644 \u0631\u0633\u0627\u0644\u0629 \u0639\u062F\u0629 \u0645\u0631\u0627\u062A.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} 5 \u0645\u0631\u062D\u0628\u0627\``,
    translate:`\uD83D\uDCCC *\u0637\u0631\u064A\u0642\u0629 \u0627\u0644\u0627\u0633\u062A\u062E\u062F\u0627\u0645:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0627\u0644\u0646\u0635\` \u0644\u0644\u062A\u0631\u062C\u0645\u0629 \u0625\u0644\u0649 \u0627\u0644\u0639\u0631\u0628\u064A\u0629.\n\u0623\u0648 \`${feat.cmd} en \u0627\u0644\u0646\u0635\` \u0644\u0644\u062A\u0631\u062C\u0645\u0629 \u0625\u0644\u0649 \u0627\u0644\u0625\u0646\u062C\u0644\u064A\u0632\u064A\u0629.\n\u270F\uFE0F \u064A\u0645\u0643\u0646 \u0627\u0644\u0631\u062F \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0648\u0643\u062A\u0627\u0628\u0629 \`${feat.cmd} en\`.\n\u270F\uFE0F \u0628\u0639\u062F \u0627\u0644\u062A\u0631\u062C\u0645\u0629 \u064A\u0633\u062A\u0628\u062F\u0644 \u0627\u0644\u0623\u0645\u0631 \u0646\u0641\u0633\u0647 \u0628\u0627\u0644\u0646\u0635 \u0627\u0644\u0645\u062A\u0631\u062C\u0645\u060C \u0628\u062F\u0648\u0646 \u0625\u0631\u0633\u0627\u0644 \u0631\u0633\u0627\u0644\u0629 \u062A\u0631\u062C\u0645\u0629 \u062C\u062F\u064A\u062F\u0629.`,
    joke:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd}\` \u0644\u0644\u062D\u0635\u0648\u0644 \u0639\u0644\u0649 \u0646\u0643\u062A\u0629 \u0639\u0634\u0648\u0627\u0626\u064A\u0629.`,
    wiki:     `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0627\u0644\u0645\u0648\u0636\u0648\u0639\` \u0644\u0644\u0628\u062D\u062B \u0641\u064A \u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A\``,
    sticker:  `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0631\u062F \u0639\u0644\u0649 \u0635\u0648\u0631\u0629 \u0628\u0640 \`${feat.cmd}\` \u0644\u062A\u062D\u0648\u064A\u0644\u0647\u0627 \u0644\u0645\u0644\u0635\u0642 \u0648\u0627\u062A\u0633\u0627\u0628.\n\u0623\u0648 \`${feat.cmd} \u0643\u0644\u0645\u0629 \u0639\u062F\u062F\` \u0644\u062C\u0644\u0628 \u0645\u0644\u0635\u0642\u0627\u062A.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} \u0642\u0637\u0629 5\``,
    cod:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd}\` \u0644\u064A\u0631\u0633\u0644 \u0627\u0644\u0628\u0648\u062A \u0631\u0627\u0628\u0637 \u0631\u0628\u0637 \u0627\u0644\u0631\u0642\u0645 \u0628\u0627\u0644\u0628\u0648\u062A \u0644\u0644\u0634\u062E\u0635 \u0627\u0644\u0622\u062E\u0631.`,
    stt:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0631\u062F \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0635\u0648\u062A\u064A\u0629 \u0628\u0640 \`${feat.cmd}\` \u0644\u062A\u062D\u0648\u064A\u0644 \u0627\u0644\u0643\u0644\u0627\u0645 \u0625\u0644\u0649 \u0646\u0635 \u0645\u0643\u062A\u0648\u0628.`,
    tts:      `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} \u0627\u0644\u0646\u0635\` \u0644\u062A\u062D\u0648\u064A\u0644 \u0627\u0644\u0646\u0635 \u0625\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0635\u0648\u062A\u064A\u0629.\n\u2022 \u0631\u062F \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0628\u0640 \`${feat.cmd}\` \u0641\u0642\u0637 \u0644\u062A\u062D\u0648\u064A\u0644\u0647\u0627 \u0635\u0648\u062A\u0627\u064B.\n\u2022 \u0644\u062A\u063A\u064A\u064A\u0631 \u0627\u0644\u0635\u0648\u062A \u0623\u0636\u0641 \u0631\u0642\u0645\u0627\u064B (1-9): \`${feat.cmd} 2 \u0627\u0644\u0646\u0635\`\n  (1\u2665\u0633\u0639\u0648\u062F\u064A\u0629 2\u2642\u0633\u0639\u0648\u062F\u064A 3\u2665\u0645\u0635\u0631\u064A\u0629 4\u2642\u0645\u0635\u0631\u064A ...)`,
    locate:   `\uD83D\uDCCC *\u0643\u064A\u0641 \u062A\u0633\u062A\u062E\u062F\u0645\u0647\u0627:*\n\u0623\u0631\u0633\u0644 \`${feat.cmd} +\u0631\u0645\u0632\u0627\u0644\u062F\u0648\u0644\u0629\u0627\u0644\u0631\u0642\u0645\` \u0644\u062A\u062A\u0628\u0639 \u0645\u0648\u0642\u0639 \u0627\u0644\u0631\u0642\u0645.\n\u270F\uFE0F \u0645\u062B\u0627\u0644: \`${feat.cmd} +966501234567\`\n\u{1F512} \u064A\u0639\u0631\u0636 \u0627\u0644\u0645\u0648\u0642\u0639 + \u0645\u0639\u0644\u0648\u0645\u0627\u062A \u0627\u0644\u0634\u0628\u0643\u0629 \u0648\u0627\u0644\u062F\u0648\u0644\u0629`,
  };
  const _featDesc = _featureDescs[feature] || "";
  const _commandLine = feat.cmd ? `\n\n\u0627\u0644\u0623\u0645\u0631: \`${feat.cmd}\`` : "";
  return {
    text: `\u2699\uFE0F *${feat.name}*\n\n${_featDesc}${_commandLine}\n\u0627\u0644\u062D\u0627\u0644\u0629: ${feat.en ? "\uD83D\uDFE2 \u0645\u064F\u0641\u0639\u064E\u0651\u0644" : "\uD83D\uDD34 \u0645\u064F\u0639\u0637\u064E\u0651\u0644"}`,
    keyboard: {
      inline_keyboard: [
        [{ text: feat.en ? "\uD83D\uDD34 \u0625\u064A\u0642\u0627\u0641" : "\uD83D\uDFE2 \u062A\u0634\u063A\u064A\u0644", callback_data: feat.tog }],
        ...(feat.edit ? [[{ text: `\u270F\uFE0F \u062A\u063A\u064A\u064A\u0631 \u0627\u0644\u0623\u0645\u0631: ${feat.cmd}`, callback_data: feat.edit }]] : []),
        [{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639 \u0644\u0644\u0642\u0627\u0626\u0645\u0629", callback_data: "menu_mymsgs" }]
      ]
    }
  };
}


// ═══════════════════════════════════════════════════════════════════════════
// [REACT-COPY v8.20.0] نسخ بالتفاعل — واجهة تيليجرام الكاملة
// ═══════════════════════════════════════════════════════════════════════════

function _rcShortJid(jid) {
  return jid ? String(jid) : "غير محدد";
}

/** يحوّل رابط دعوة أو jid إلى معرّف مجموعة حقيقي عبر جلسة واتساب النشطة. */
export async function resolveGroupTarget(userId, input) {
  const raw = String(input || "").trim();
  if (!raw) return { error: "أرسل رابط دعوة المجموعة أو معرّفها." };
  if (/^[A-Za-z0-9._:-]{3,128}@g\.us$/.test(raw)) return { jid: raw };
  const linkMatch = raw.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{8,})/i);
  let code = linkMatch ? linkMatch[1] : null;
  if (!code && /^[A-Za-z0-9_-]{15,}$/.test(raw)) code = raw;
  if (!code) return { error: "الرابط غير صالح. مثال: https://chat.whatsapp.com/XXXXXXXXXXXX" };
  const sock = _deps.inMemoryDB?.sessions?.get(String(userId))?.sock;
  if (!sock?.groupGetInviteInfo) return { error: "لا توجد جلسة واتساب نشطة لقراءة رابط الدعوة." };
  try {
    const info = await sock.groupGetInviteInfo(code);
    const jid = info?.id || info?.gid;
    if (!jid || !String(jid).endsWith("@g.us")) return { error: "تعذّر قراءة المجموعة من هذا الرابط." };
    return { jid: String(jid), subject: info?.subject || "" };
  } catch (error) {
    return { error: `تعذّر قراءة رابط الدعوة: ${String(error?.message || error).slice(0, 120)}` };
  }
}

// ── [REACT-COPY] اختيار المجموعة من قائمة (مرتّبة + تثبيت) ──
const _rcLists = new Map();

async function _rcLoadGroups(userId) {
  const scope = _deps.inMemoryDB;
  let groups = Array.isArray(scope?.groupsCache?.get?.(String(userId))) ? scope.groupsCache.get(String(userId)) : [];
  const sess = scope?.sessions?.get?.(String(userId));
  const sock = sess?.sock || (sess && typeof sess.sendMessage === "function" ? sess : null);
  // [RC-PICKER v8.21.2] نطلب القائمة من واتساب دائماً (المجموعات تُضاف/تُحذف باستمرار)
  if (sock?.groupFetchAllParticipating) {
    try {
      const fetched = await sock.groupFetchAllParticipating();
      const arr = fetched ? Object.values(fetched) : [];
      if (arr.length) {
        groups = arr;
        try { scope?.groupsCache?.set?.(String(userId), arr); } catch { }
      }
    } catch (error) {
      try { _deps.logger?.warn?.(`[RC-PICKER] تعذّر جلب المجموعات: ${String(error?.message || error).slice(0, 120)}`); } catch { }
    }
  }
  // لا شيء؟ اعرض آخر قائمة عُرضت في هذه الجلسة بدل رسالة «لا توجد مجموعات»
  if (!groups.length) groups = _rcLists.get(String(userId)) || [];
  const pinned = listPins(userId);
  const sorted = sortGroups(Array.isArray(groups) ? groups : [], pinned);
  if (sorted.length) _rcLists.set(String(userId), sorted);
  return sorted;
}

function _rcPinnedSet(userId) {
  return new Set(listPins(userId).map(String));
}

function _rcPickMenu(userId, role, page = 0) {
  const list = _rcLists.get(String(userId)) || [];
  const pinned = _rcPinnedSet(userId);
  const { items, page: cur, total } = paginate(list, page);
  const label = role === "from" ? "المصدر" : "الهدف";
  const rows = items.map((g, i) => {
    const idx = cur * GROUP_PAGE_SIZE + i;
    const star = pinned.has(String(g.id)) ? "📌" : "☆";
    return [
      { text: `${star} ${shortName(g.subject || g.id, 30)}`, callback_data: `mymsgs_rcsel_${role}_${idx}` },
      { text: pinned.has(String(g.id)) ? "📌 إزالة" : "📌 تثبيت", callback_data: `mymsgs_rcpin_${role}_${idx}` },
    ];
  });
  const nav = [];
  if (cur > 0) nav.push({ text: "◀️ السابق", callback_data: `mymsgs_rcpick_${role}_${cur - 1}` });
  if (cur < total - 1) nav.push({ text: "التالي ▶️", callback_data: `mymsgs_rcpick_${role}_${cur + 1}` });
  const keyboard = [...rows];
  if (nav.length) keyboard.push(nav);
  keyboard.push([{ text: "🔗 إدخال رابط دعوة بدل القائمة", callback_data: `mymsgs_rclink_${role}` }]);
  keyboard.push([{ text: "◀️ رجوع", callback_data: "mymsgs_show_reactcopy" }]);
  return {
    text:
      `📥 *اختر مجموعة ${label}*\n\n` +
      `المجموعات المثبَّتة 📌 أولاً، ثم الأسماء الإنجليزية أبجدياً، ثم العربية، والرموز/الإيموجي آخر القائمة.\n` +
      `الصفحة ${cur + 1} من ${total} · العدد ${list.length}` +
      (list.length ? "" : "\n\n⚠️ لا توجد مجموعات في الذاكرة — سيتم جلبها من واتساب عند الحاجة."),
    keyboard: { inline_keyboard: keyboard },
  };
}

// ─────────── [RC-UI v8.22.0] إعدادات «نسخ بالتفاعل» — إعادة بناء كاملة ───────────
//  • القراءة/الحفظ على رقم السوكت الفعلي (كان يُحفظ على «الرقم النشط» فيضيع الإيموجي).
//  • الإيموجي: أزرار سريعة + تعدد + إفراغ + إرجاع 📌 (لا يُعاد فرض 📌 على المستخدم).
//  • خيارات إضافية: حذف الأصل بعد النسخ، من يستطيع التفاعل، عرض مرة واحدة.

const RC_EMOJI_CHOICES = ["📌", "⭐", "❤️", "🔥", "👀", "✅", "😂", "👍"];

function _rcNumber(userId) {
  const user = _deps.getUser(userId);
  if (!user) return null;
  try {
    const sess = _deps.inMemoryDB?.sessions?.get?.(String(userId));
    const sock = sess?.sock || (sess && typeof sess.sendMessage === "function" ? sess : null);
    if (sock) {
      const n = resolveMyMsgsSocketNumber(user, sock);
      if (n) return n;
    }
  } catch { }
  const active = resolveActiveNumber(user);
  if (active) return active;
  return (user.whatsappNumbers || [])[0]?.number || null;
}

function _rcRead(userId) {
  const user = _deps.getUser(userId) || {};
  const number = _rcNumber(userId);
  return number ? getMyMsgsSettingsForNumber(user, number) : getMyMsgsSettings(user);
}

function _rcPatch(userId, patch) {
  const number = _rcNumber(userId);
  if (!number) return null;
  return saveMyMsgsSettingsForNumber(userId, number, patch);
}

/** يفصل قائمة الإيموجي المخزّنة إلى مصفوفة نظيفة. */
function _rcEmojiList(raw) {
  return String(raw || "").split(/[\s,،]+/).map((x) => x.replace(/[\uFE0E\uFE0F]/g, "").trim()).filter(Boolean);
}

/** يعيد نص الإيموجي من مصفوفة (بلا تكرار). */
function _rcJoinEmojis(list) {
  return [...new Set(list.filter(Boolean))].join(" ");
}

function _rcState(s) {
  const emojis = _rcEmojiList(s.reactCopyEmoji);
  const rawList = String(s.reactCopyEmoji || "").split(/[\s,،]+/).map((x) => x.trim()).filter(Boolean);
  return {
    emojis,
    effective: rawList.length ? rawList.join(" ") : "📌 (افتراضي)",
    on: Boolean(s.reactCopyEnabled),
    from: s.reactCopyFrom || null,
    to: s.reactCopyTo || null,
    viewOnce: s.reactCopyViewOnce === true,
    allSenders: Boolean(s.reactCopyAllSenders),
    deleteOriginal: s.reactCopyDeleteOriginal === true,
  };
}

function _rcName(jid) {
  if (!jid) return "—";
  const list = _rcLists.get("__names") || {};
  return list[jid] || jid;
}

function _rcRememberNames(userId) {
  const list = _rcLists.get(String(userId)) || [];
  const map = {};
  for (const g of list) if (g?.id) map[String(g.id)] = String(g.subject || g.name || g.id);
  _rcLists.set("__names", map);
}

/** لوحة إعدادات «نسخ بالتفاعل» — واجهة واحدة واضحة. */
export function myMsgsReactCopyMenu(s) {
  const st = _rcState(s);
  const text =
    `📥 *نسخ بالتفاعل*\n\n` +
    `تفاعل بإيموجي على رسالة في مجموعة المصدر ⇒ يُنسخ محتواها إلى مجموعة الهدف.\n` +
    `• بلا رسالة تأكيد في الشات وبلا علامة «محوّلة».\n` +
    `• يدعم: نص · صورة · فيديو · فويس · مستند · ملصق · *عرض مرة واحدة*.\n\n` +
    `الحالة: ${st.on ? "🟢 مفعّل" : "🔴 متوقف"}\n` +
    `الإيموجي المشغّل: ${st.effective}\n` +
    `المصدر: ${st.from ? _rcName(st.from) : "أي مجموعة"}\n` +
    `الهدف: ${st.to ? _rcName(st.to) : "⚠️ غير محدد"}\n` +
    `عرض مرة واحدة: ${st.viewOnce ? "يبقى كما هو" : "⚪ يُرسل عادياً (يُفتح دائماً)"}\n` +
    `من يستطيع التفاعل: ${st.allSenders ? "👥 كل الأعضاء" : "👤 المالك فقط"}` +
    (st.deleteOriginal ? `\nحذف الأصل بعد النسخ: 🟢 نعم` : "");
  const chips = [];
  for (let i = 0; i < RC_EMOJI_CHOICES.length; i += 4) {
    chips.push(RC_EMOJI_CHOICES.slice(i, i + 4).map((emo, j) => {
      const idx = i + j;
      const active = st.emojis.includes(emo.replace(/[\uFE0E\uFE0F]/g, ""));
      return { text: `${active ? "✅" : "➕"} ${emo}`, callback_data: `mymsgs_rc_e_${idx}` };
    }));
  }
  return {
    text,
    keyboard: {
      inline_keyboard: [
        [{ text: st.on ? "🔴 إيقاف الميزة" : "🟢 تشغيل الميزة", callback_data: "mymsgs_rc_toggle" }],
        ...chips,
        [
          { text: "✏️ إيموجي آخر…", callback_data: "mymsgs_rc_emoji_custom" },
          { text: "🧹 إفراغ الإيموجي", callback_data: "mymsgs_rc_emoji_clear" },
        ],
        [{ text: "🔁 إرجاع 📌 الافتراضي", callback_data: "mymsgs_rc_emoji_default" }],
        [
          { text: "📤 مجموعة المصدر", callback_data: "mymsgs_rc_from" },
          { text: "📥 مجموعة الهدف", callback_data: "mymsgs_rc_to" },
        ],
        [
          { text: `👁 عرض مرة واحدة: ${st.viewOnce ? "🟢" : "⚪"}`, callback_data: "mymsgs_rc_viewonce" },
          { text: `👥 من يستطيع: ${st.allSenders ? "الجميع" : "المالك"}`, callback_data: "mymsgs_rc_who" },
        ],
        [{ text: `${st.deleteOriginal ? "🟢" : "⚪"} حذف الأصل بعد النسخ`, callback_data: "mymsgs_rc_delorig" }],
        [{ text: "🩺 فحص: لماذا لا يُنسخ؟", callback_data: "mymsgs_rc_diag" }],
        [
          { text: "🧹 مسح المصدر", callback_data: "mymsgs_rc_clearfrom" },
          { text: "🧹 مسح الهدف", callback_data: "mymsgs_rc_clearto" },
        ],
        [{ text: "◀️ رجوع للقائمة", callback_data: "menu_mymsgs" }],
      ],
    },
  };
}

async function _rcSendMenu(bot2, chatId, userId) {
  const s = _rcRead(userId);
  const menu = myMsgsReactCopyMenu(s);
  await bot2.sendMessage(chatId, menu.text, { parse_mode: "Markdown", reply_markup: menu.keyboard });
  return true;
}

/** معالج أزرار «نسخ بالتفاعل» — يعيد true إذا تعامل مع الزر. */
export async function handleReactCopyCallback(bot2, chatId, userId, data) {
  if (!data.startsWith("mymsgs_rc_")) return false;
  const s = _rcRead(userId);

  if (data === "mymsgs_rc_toggle") {
    const ns = _rcPatch(userId, { reactCopyEnabled: !s.reactCopyEnabled });
    if (ns?.reactCopyEnabled && !ns.reactCopyTo) {
      await bot2.sendMessage(chatId, "⚠️ الميزة تعمل لكن *مجموعة الهدف غير محددة* — لن يُنسخ شيء قبل تحديدها من «📥 مجموعة الهدف».", { parse_mode: "Markdown" });
    }
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_viewonce") {
    _rcPatch(userId, { reactCopyViewOnce: !(s.reactCopyViewOnce === true) });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_who") {
    _rcPatch(userId, { reactCopyAllSenders: !s.reactCopyAllSenders });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_diag") {
    const recent = getRecentReactions(5);
    const _rcStore = persistentStoreStats(userId);
    const lines = recent.length
      ? recent.map((r) => `• ${new Date(r.at).toLocaleTimeString("ar-EG")} — ${r.emoji || "-"} من ${String(r.reactor || "-").split("@")[0]} ⇒ ${r.matched ? "✅ نُسخت" : "⛔ " + (r.reason === "not-owner" ? "ليس صاحب الحساب" : r.reason === "emoji-mismatch" ? "إيموجي غير مطابق" : r.reason === "duplicate" ? "مكرر" : r.reason || "مرفوض")}`)
      : "لا تفاعلات مرصودة بعد.";
    await bot2.sendMessage(chatId,
      `🩺 *فحص نسخ بالتفاعل*\n\n` +
      `المصدر: ${s.reactCopyFrom ? _rcName(s.reactCopyFrom) : "أي مجموعة"}\n` +
      `الهدف: ${s.reactCopyTo ? _rcName(s.reactCopyTo) : "⚠️ غير محدد"}\n` +
      `الإيموجي: ${_rcState(s).effective}\n` +
      `من يستطيع: ${s.reactCopyAllSenders ? "كل الأعضاء" : "المالك فقط"}\n\n` +
      `*ذاكرة عرض-مرة:* ${viewOnceCacheStats().items} عنصر · ${Math.round(viewOnceCacheStats().bytes / 1048576 * 10) / 10}MB\n` +
      `*المخزن الدائم:* ${_rcStore.messages} رسالة · ${_rcStore.groups} مجموعة · ${_rcStore.mediaItems} وسائط · ${Math.round(_rcStore.mediaBytes / 1048576 * 10) / 10}MB\n` +
      `*آخر طريقة تنزيل ناجحة:* ${lastViewOnceMethod() || '—'}\n` +
      `*حرس اللوحة:* ${(() => { const k = keepaliveStats(); return k.started ? `منفذ ${k.port || '—'} · نبضات ${k.pings} · آخر نجاح ${k.minutesSinceOk ?? '—'} د` : 'غير مفعّل'; })()}\n\n` +
      `*آخر التفاعلات:*\n${lines}\n\n` +
      (s.reactCopyAllSenders ? "" : "ℹ️ إن كنت تتفاعل من رقم مختلف عن رقم البوت ⇒ فعّل «👥 من يستطيع: الجميع»."),
      { parse_mode: "Markdown" });
    return true;
  }
  if (data === "mymsgs_rc_delorig") {
    _rcPatch(userId, { reactCopyDeleteOriginal: !(s.reactCopyDeleteOriginal === true) });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_clearfrom") {
    _rcPatch(userId, { reactCopyFrom: null });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_clearto") {
    _rcPatch(userId, { reactCopyTo: null, reactCopyEnabled: false });
    await bot2.sendMessage(chatId, "🧹 تم مسح مجموعة الهدف وإيقاف الميزة.");
    return _rcSendMenu(bot2, chatId, userId);
  }
  // ── الإيموجي: تبديل سريع / إفراغ / افتراضي / مخصص ──
  if (data.startsWith("mymsgs_rc_e_")) {
    const idx = Number(data.slice("mymsgs_rc_e_".length));
    const emo = RC_EMOJI_CHOICES[idx];
    if (!emo) return _rcSendMenu(bot2, chatId, userId);
    const key = emo.replace(/[\uFE0E\uFE0F]/g, "");
    const list = _rcEmojiList(s.reactCopyEmoji);
    const next = list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
    _rcPatch(userId, { reactCopyEmoji: _rcJoinEmojis(next) });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_emoji_clear") {
    _rcPatch(userId, { reactCopyEmoji: "" });
    await bot2.sendMessage(chatId, "🧹 أُفرغت قائمة الإيموجي.\nℹ️ ما دامت فارغة سيُستخدم 📌 تلقائياً — أضف إيموجي من الأزرار أعلاه لتغييره.");
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_emoji_default") {
    _rcPatch(userId, { reactCopyEmoji: "📌" });
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data === "mymsgs_rc_emoji_custom") {
    const { setState } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setState(userId, "mymsgs_rc_input", { field: "reactCopyEmoji" });
    await bot2.sendMessage(chatId, "✏️ *أرسل الإيموجي الآن*\n\nمثال: ❤️ — أو أكثر من واحد بمسافة: 📌 ⭐ ❤️\nأو أرسل /cancel للإلغاء.", { parse_mode: "Markdown" });
    return true;
  }
  // اختيار المجموعة من قائمة حقيقية
  if (data === "mymsgs_rc_from" || data === "mymsgs_rc_to") {
    const role = data.endsWith("_from") ? "from" : "to";
    await bot2.sendMessage(chatId, "⏳ جارٍ جلب مجموعاتك…");
    const list = await _rcLoadGroups(userId);
    _rcRememberNames(userId);
    if (!list.length) {
      const sess = _deps.inMemoryDB?.sessions?.get?.(String(userId));
      const _s0 = sess?.sock || (sess && typeof sess.sendMessage === "function" ? sess : null);
      const hasSock = Boolean(_s0?.sendMessage);
      await bot2.sendMessage(chatId, hasSock
        ? "⚠️ واتساب لم يُرجع أي مجموعة لهذا الرقم. اضغط «🔄 إعادة المحاولة»، وإن بقيت فارغة فالمشكلة من اتصال الجلسة لا من البوت."
        : "⚠️ لا توجد جلسة واتساب متصلة الآن لهذا الحساب — اربط الرقم أولاً ثم أعد المحاولة.", {
        reply_markup: { inline_keyboard: [[{ text: "🔄 إعادة المحاولة", callback_data: "mymsgs_rc_" + role }], [{ text: "🔗 إدخال رابط دعوة", callback_data: `mymsgs_rclink_${role}` }], [{ text: "◀️ رجوع", callback_data: "mymsgs_show_reactcopy" }]] },
      });
      return true;
    }
    const pick = _rcPickMenu(userId, role, 0);
    await bot2.sendMessage(chatId, pick.text, { parse_mode: "Markdown", reply_markup: pick.keyboard });
    return true;
  }
  if (data.startsWith("mymsgs_rcpick_")) {
    const [, , , role, page] = data.split("_");
    const pick = _rcPickMenu(userId, role, Number(page) || 0);
    await bot2.sendMessage(chatId, pick.text, { parse_mode: "Markdown", reply_markup: pick.keyboard });
    return true;
  }
  if (data.startsWith("mymsgs_rcpin_")) {
    const [, , , role, idx] = data.split("_");
    const list = _rcLists.get(String(userId)) || [];
    const group = list[Number(idx)];
    if (!group) { await _rcSendMenu(bot2, chatId, userId); return true; }
    togglePin(userId, group.id);
    await _rcLoadGroups(userId);
    _rcRememberNames(userId);
    const page = Math.floor((Number(idx) || 0) / GROUP_PAGE_SIZE);
    const pick = _rcPickMenu(userId, role, page);
    await bot2.sendMessage(chatId, pick.text, { parse_mode: "Markdown", reply_markup: pick.keyboard });
    return true;
  }
  if (data.startsWith("mymsgs_rcsel_")) {
    const [, , , role, idx] = data.split("_");
    const list = _rcLists.get(String(userId)) || [];
    const group = list[Number(idx)];
    if (!group) { await bot2.sendMessage(chatId, "⚠️ انتهت صلاحية القائمة — أعد فتحها."); return true; }
    const field = role === "from" ? "reactCopyFrom" : "reactCopyTo";
    const current = _rcRead(userId);
    const other = role === "from" ? current.reactCopyTo : current.reactCopyFrom;
    if (other && String(other) === String(group.id)) {
      await bot2.sendMessage(chatId, "⚠️ لا يمكن أن تكون مجموعة المصدر هي نفسها مجموعة الهدف.");
      return true;
    }
    _rcPatch(userId, { [field]: group.id });
    await bot2.sendMessage(chatId, `✅ ${role === "from" ? "المصدر" : "الهدف"}: ${group.subject || group.id}`);
    return _rcSendMenu(bot2, chatId, userId);
  }
  if (data.startsWith("mymsgs_rclink_")) {
    const role = data.endsWith("_from") ? "from" : "to";
    const field = role === "from" ? "reactCopyFrom" : "reactCopyTo";
    const { setState } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setState(userId, "mymsgs_rc_input", { field });
    await bot2.sendMessage(chatId, `🔗 أرسل رابط دعوة مجموعة ${role === "from" ? "المصدر" : "الهدف"} — مثال:\nhttps://chat.whatsapp.com/XXXXXXXXXXXX`, { parse_mode: "Markdown" });
    return true;
  }
  return false;
}

/** إدخال نصي لخطوات «نسخ بالتفاعل». */
export async function handleReactCopyInput(bot2, chatId, userId, text, state) {
  if (state?.state !== "mymsgs_rc_input") return false;
  const field = state.data?.field;
  const { clearState } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
  const value = String(text || "").trim();

  if (field === "reactCopyEmoji") {
    const list = _rcEmojiList(value);
    if (!list.length) {
      clearState(userId);
      _rcPatch(userId, { reactCopyEmoji: "" });
      await bot2.sendMessage(chatId, "🧹 أُفرغت قائمة الإيموجي (سيُستخدم 📌 تلقائياً حتى تضيف غيرها).");
      return _rcSendMenu(bot2, chatId, userId);
    }
    clearState(userId);
    _rcPatch(userId, { reactCopyEmoji: _rcJoinEmojis(list) });
    await bot2.sendMessage(chatId, `✅ الإيموجي المشغّل الآن: ${_rcJoinEmojis(list)}`);
    return _rcSendMenu(bot2, chatId, userId);
  }

  if (field === "reactCopyFrom" || field === "reactCopyTo") {
    if (!value || ["بدون", "الكل", "الغاء", "إلغاء", "-"].includes(value)) {
      if (field === "reactCopyFrom") {
        clearState(userId);
        _rcPatch(userId, { reactCopyFrom: null });
        await bot2.sendMessage(chatId, "✅ المصدر الآن: أي مجموعة (تفاعل الإيموجي في أي مجموعة يُفعّل النسخ).");
        return _rcSendMenu(bot2, chatId, userId);
      }
      await bot2.sendMessage(chatId, "⚠️ مجموعة الهدف مطلوبة — أرسل رابط دعوة المجموعة.");
      return true;
    }
    const resolved = await resolveGroupTarget(userId, value);
    if (resolved.error) {
      await bot2.sendMessage(chatId, `❌ ${resolved.error}`);
      return true;
    }
    const current = _rcRead(userId);
    const other = field === "reactCopyFrom" ? current.reactCopyTo : current.reactCopyFrom;
    if (other && other === resolved.jid) {
      await bot2.sendMessage(chatId, "⚠️ لا يمكن أن تكون مجموعة المصدر هي نفسها مجموعة الهدف.");
      return true;
    }
    clearState(userId);
    _rcPatch(userId, { [field]: resolved.jid });
    const label = resolved.subject ? `«${resolved.subject}»` : resolved.jid;
    await bot2.sendMessage(chatId, `✅ تم تحديد ${field === "reactCopyFrom" ? "المصدر" : "الهدف"}: ${label}`);
    return _rcSendMenu(bot2, chatId, userId);
  }

  clearState(userId);
  return true;
}

export async function handleMyMsgsMenu(bot2, chatId, userId) {
  const user = _deps.getUser(userId);
  const s = getMyMsgsSettings(user);
  await bot2.sendMessage(
    chatId,
    `\u{1F4E4} *\u0642\u0633\u0645 \u0631\u0633\u0627\u0626\u0644\u064A*\n\n\u0623\u0648\u0627\u0645\u0631 \u062A\u0631\u0633\u0644\u0647\u0627 \u0623\u0646\u062A \u0641\u064A \u0623\u064A \u0645\u062D\u0627\u062F\u062B\u0629 \u0648\u0627\u062A\u0633\u0627\u0628:\n\n\u{1F5BC}\uFE0F *${s.profilePicCmd}*\n\u064A\u0631\u0633\u0644 \u0635\u0648\u0631\u0629 \u0628\u0631\u0648\u0641\u0627\u064A\u0644 \u0627\u0644\u0634\u062E\u0635 \u0623\u0648 \u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629\n\n\u{1F465} *${s.exportMembersCmd}*\n(\u062F\u0627\u062E\u0644 \u0645\u062C\u0645\u0648\u0639\u0629) \u064A\u0631\u0633\u0644 \u0645\u0644\u0641 \u0628\u0643\u0644 \u0623\u0631\u0642\u0627\u0645 \u0627\u0644\u0623\u0639\u0636\u0627\u0621\n\n\u{1F501} *${s.copyCmd}*\n(\u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629) \u064A\u0639\u064A\u062F \u0625\u0631\u0633\u0627\u0644\u0647\u0627 \u0628\u062F\u0648\u0646 "\u0645\u062D\u0648\u0651\u0644\u0629"\n\n\u{1F5BC}\uFE0F *${s.imgCmd} \u0646\u0635 \u0639\u062F\u062F*\n\u064A\u0628\u062D\u062B \u0639\u0646 \u0635\u0648\u0631 \u2014 \u0645\u062B\u0627\u0644: \`${s.imgCmd} \u0643\u0644\u0628 5\`\n\n\u{1F3AC} *${s.vidCmd} \u0646\u0635 \u0639\u062F\u062F*\n\u064A\u064F\u0646\u0632\u0651\u0644 \u0641\u064A\u062F\u064A\u0648\u0647\u0627\u062A \u064A\u0648\u062A\u064A\u0648\u0628 \u2014 \u0645\u062B\u0627\u0644: \`${s.vidCmd} \u0642\u0637\u0629 2\`\n\n\u{1F4F1} *${s.tiktokCmd} \u0646\u0635 \u0639\u062F\u062F*\n\u064A\u0628\u062D\u062B \u0648\u064A\u0646\u0632\u0651\u0644 \u0645\u0646 \u062A\u064A\u0643 \u062A\u0648\u0643 (\u062D\u062A\u0649 20) \u2014 \u0645\u062B\u0627\u0644: \`${s.tiktokCmd} \u062A\u062D\u0634\u064A\u0634 \u0639\u0631\u0627\u0642\u064A 3\`\n\n\u{1F3B5} *${s.songCmd} \u0646\u0635 \u0639\u062F\u062F*\n\u064A\u064F\u0646\u0632\u0651\u0644 \u0623\u063A\u0627\u0646\u064A \u2014 \u0645\u062B\u0627\u0644: \`${s.songCmd} \u0641\u064A\u0631\u0648\u0632 2\`\n\n\u{1F916} *${s.aiCmd} \u0633\u0624\u0627\u0644\u0643*\n\u064A\u0631\u062F \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u2014 \u0645\u062B\u0627\u0644: \`${s.aiCmd} \u0645\u0627 \u0647\u0648 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A\`\n\n\u{1F5D1}\uFE0F *${s.delCmd} \u0639\u062F\u062F*\n\u064A\u062D\u0630\u0641 \u0622\u062E\u0631 N \u0631\u0633\u0627\u0644\u0629 \u0623\u0631\u0633\u0644\u062A\u0647\u0627 (\u0644\u0644\u062C\u0645\u064A\u0639) \u2014 \u0645\u062B\u0627\u0644: \`${s.delCmd} 5\`\n\n\u{1F3A8} *${s.aiImgCmd} \u0648\u0635\u0641*\n\u064A\u0648\u0644\u0651\u062F \u0635\u0648\u0631\u0629 \u0628\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u2014 \u0645\u062B\u0627\u0644: \`${s.aiImgCmd} \u063A\u0631\u0648\u0628 \u0627\u0644\u0634\u0645\u0633 \u0641\u0648\u0642 \u0627\u0644\u062C\u0628\u0627\u0644\`\n\n\u{1F3A5} *${s.filmCmd} \u0627\u0633\u0645 \u0627\u0644\u0641\u064A\u0644\u0645*\n\u064A\u0646\u0632\u0651\u0644 \u0641\u064A\u0644\u0645 \u0643\u0627\u0645\u0644 \u0645\u0646 \u064A\u0648\u062A\u064A\u0648\u0628 \u2014 \u0645\u062B\u0627\u0644: \`${s.filmCmd} inception\``,
    { parse_mode: "Markdown", reply_markup: myMsgsMenuKeyboard(s) }
  );
}

export async function handleMyMsgsCallback(bot2, chatId, userId, data) {
  const user = _deps.getUser(userId);
  const s = getMyMsgsSettings(user);
  if (data === "menu_mymsgs") {
    await handleMyMsgsMenu(bot2, chatId, userId);
    return;
  }
  if (data === "mymsgs_toggle_linkvid") {
    const ns = saveMyMsgsSettings(userId, { linkVideoEnabled: !s.linkVideoEnabled });
    await bot2.sendMessage(
      chatId,
      ns.linkVideoEnabled
        ? "\u2705 \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648\u0647\u0627\u062A \u0645\u0646 \u0627\u0644\u0631\u0627\u0628\u0637 \u0645\u0641\u0639\u0651\u0644\u061B \u0627\u0644\u0645\u0639\u0627\u0644\u062C\u0629 \u0645\u0642\u064A\u0651\u062F\u0629 \u0628\u0627\u0644\u0645\u062C\u0645\u0648\u0639\u0629 \u0627\u0644\u0645\u062D\u062F\u062F\u0629."
        : "\u274C \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648\u0647\u0627\u062A \u0645\u0646 \u0627\u0644\u0631\u0627\u0628\u0637 \u0645\u0639\u0637\u0651\u0644.",
      { reply_markup: myMsgsMenuKeyboard(ns) }
    );
    return;
  }
  // [REACT-COPY v8.20.0] لوحة نسخ بالتفاعل
  if (data === "mymsgs_show_reactcopy") {
    await _rcSendMenu(bot2, chatId, userId);
    return;
  }
  if (data.startsWith("mymsgs_rc_")) {
    const done = await handleReactCopyCallback(bot2, chatId, userId, data);
    if (done) return;
  }
  if (data === "mymsgs_show_help") {
    await bot2.sendMessage(
      chatId,
      `📘 الأكواد المساعدة\n\n${myMsgsCommandHelpText(s)}\n\nأرسل أوامر الإدارة من رقم واتساب المرتبط.`,
      { reply_markup: myMsgsMenuKeyboard(s) }
    );
    return;
  }
  // [NEW-FEATURE-SITEGEN] زر أداة المواقع المؤقتة داخل رسائلي — مقفول على المطوّر فقط
  if (data === "mymsgs_show_sitegen") {
    if (userId !== _deps.DEVELOPER_ID) {
      await bot2.sendMessage(chatId, "\u{1F512} \u0647\u0630\u0647 \u0627\u0644\u0645\u064A\u0632\u0629 \u0645\u062E\u0635\u0651\u0635\u0629 \u0644\u0645\u0637\u0648\u0651\u0631 \u0627\u0644\u0628\u0648\u062A \u0641\u0642\u0637.", { reply_markup: myMsgsMenuKeyboard(s) });
      return;
    }
    const { getTemplateList } = await import('./site-generator.mjs');
    const templates = getTemplateList().join("\n");
    await bot2.sendMessage(
      chatId,
      `\u{1F9F0} *\u0623\u062F\u0627\u0629 \u0627\u0644\u0645\u0648\u0627\u0642\u0639 \u0627\u0644\u0645\u0624\u0642\u062A\u0629*\n\n` +
      `\u062A\u0646\u0634\u0626 \u0645\u0648\u0642\u0639 \u0639\u0627\u0645 \u0645\u0624\u0642\u062A \u0628\u0631\u0627\u0628\u0637 \u062D\u0642\u064A\u0642\u064A\u060c \u0648\u062A\u0631\u062C\u0651\u0639\u0644\u0643 \u0623\u064A \u0628\u064A\u0627\u0646\u0627\u062A \u064A\u0631\u0633\u0644\u0647\u0627 \u0627\u0644\u0632\u0648\u0627\u0631 \u0647\u0646\u0627 \u0645\u0628\u0627\u0634\u0631\u0629 \u0641\u064A \u0646\u0641\u0633 \u0627\u0644\u0645\u062D\u0627\u062F\u062B\u0629.\n\n` +
      `*\u0627\u0644\u0623\u0648\u0627\u0645\u0631 (\u0627\u0643\u062A\u0628\u0647\u0627 \u0643\u0646\u0635 \u0639\u0627\u062F\u064A \u0641\u064A \u0627\u0644\u0634\u0627\u062A):*\n` +
      "`\u0627\u062F\u0627\u0629 \u062A\u0634\u063A\u064A\u0644 <\u0643\u0648\u062F> <\u0646\u0648\u0639> <\u0627\u0633\u0645 \u0627\u0644\u0645\u0648\u0642\u0639>`\n" +
      "`\u0627\u062F\u0627\u0629 \u0627\u064A\u0642\u0627\u0641 <\u0643\u0648\u062F>` \u2014 \u064A\u0648\u0642\u0641 \u0627\u0644\u0645\u0648\u0642\u0639 \u0648\u064A\u063A\u0644\u0642 \u062C\u0644\u0633\u062A\u0647\n" +
      "`\u0627\u062F\u0627\u0629 \u0642\u0627\u0626\u0645\u0629` \u2014 \u064A\u0639\u0631\u0636 \u0643\u0644 \u0627\u0644\u0645\u0648\u0627\u0642\u0639 \u0627\u0644\u0634\u063A\u0651\u0627\u0644\u0629 \u062D\u0627\u0644\u064A\u0627\u064B (\u064A\u0645\u0643\u0646 \u062A\u0634\u063A\u064A\u0644 \u0639\u062F\u0629 \u0645\u0648\u0627\u0642\u0639 \u0628\u0646\u0641\u0633 \u0627\u0644\u0648\u0642\u062A)\n\n" +
      `*\u0627\u0644\u0623\u0646\u0648\u0627\u0639 \u0627\u0644\u0645\u062F\u0639\u0648\u0645\u0629:*\n${templates}\n\n` +
      "\u2709\uFE0F \u0645\u062B\u0627\u0644: `\u0627\u062F\u0627\u0629 \u062A\u0634\u063A\u064A\u0644 promo1 contact \u0646\u0645\u0648\u0630\u062C \u062A\u0648\u0627\u0635\u0644 \u0627\u0644\u0639\u0631\u0648\u0636`",
      { parse_mode: "Markdown", reply_markup: myMsgsMenuKeyboard(s) }
    );
    return;
  }
  if (data.startsWith("mymsgs_show_") && data !== "mymsgs_show_codes") {
    const feature = data.replace("mymsgs_show_", "");
    const sub = myMsgsFeatureSubMenu(s, feature);
    if (sub) {
      await bot2.sendMessage(chatId, sub.text, { parse_mode: "Markdown", reply_markup: sub.keyboard });
    } else {
      await bot2.sendMessage(chatId, "\u274C \u0645\u064A\u0632\u0629 \u063A\u064A\u0631 \u0645\u0639\u0631\u0648\u0641\u0629", { reply_markup: myMsgsMenuKeyboard(s) });
    }
    return;
  }
  if (data === "mymsgs_toggle_pic") {
    const ns = saveMyMsgsSettings(userId, { profilePicEnabled: !s.profilePicEnabled });
    await bot2.sendMessage(chatId, ns.profilePicEnabled ? `\u2705 \u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644 \u0645\u0641\u0639\u0651\u0644\u0629 \u2014 \u0623\u0631\u0633\u0644 *${ns.profilePicCmd}*` : `\u274C \u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644 \u0645\u0639\u0637\u0651\u0644\u0629`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "pic"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_gm") {
    const ns = saveMyMsgsSettings(userId, { exportMembersEnabled: !s.exportMembersEnabled });
    await bot2.sendMessage(chatId, ns.exportMembersEnabled ? `\u2705 \u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0623\u0631\u0633\u0644 *${ns.exportMembersCmd}* \u062F\u0627\u062E\u0644 \u0645\u062C\u0645\u0648\u0639\u0629` : `\u274C \u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "gm"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_copy") {
    const ns = saveMyMsgsSettings(userId, { copyEnabled: !s.copyEnabled });
    await bot2.sendMessage(chatId, ns.copyEnabled ? `\u2705 \u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644 \u0645\u0641\u0639\u0651\u0644\u0629 \u2014 \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0628\u0640 *${ns.copyCmd}*` : `\u274C \u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644 \u0645\u0639\u0637\u0651\u0644\u0629`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "copy"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_removebg") {
    const ns=saveMyMsgsSettings(userId,{removeBgEnabled: s.removeBgEnabled === false});
    const sub=myMsgsFeatureSubMenu(ns,"removebg");
    await bot2.sendMessage(chatId,sub.text,{parse_mode:"Markdown",reply_markup:sub.keyboard});return;
  }
  if (data === "mymsgs_toggle_img") {
    const ns = saveMyMsgsSettings(userId, { imgEnabled: !s.imgEnabled });
    await bot2.sendMessage(chatId, ns.imgEnabled ? `\u2705 \u0628\u062D\u062B \u0627\u0644\u0635\u0648\u0631 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.imgCmd} \u0643\u0644\u0628 5*` : `\u274C \u0628\u062D\u062B \u0627\u0644\u0635\u0648\u0631 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "img"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_vid") {
    const ns = saveMyMsgsSettings(userId, { vidEnabled: !s.vidEnabled });
    await bot2.sendMessage(chatId, ns.vidEnabled ? `\u2705 \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.vidCmd} \u0642\u0637\u0629 2*` : `\u274C \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "vid"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_tiktok") {
    const ns = saveMyMsgsSettings(userId, { tiktokEnabled: !s.tiktokEnabled });
    await bot2.sendMessage(chatId, ns.tiktokEnabled ? `\u2705 \u062A\u064A\u0643 \u062A\u0648\u0643 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.tiktokCmd} \u062A\u062D\u0634\u064A\u0634 3*` : `\u274C \u062A\u064A\u0643 \u062A\u0648\u0643 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "tiktok"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_song") {
    const ns = saveMyMsgsSettings(userId, { songEnabled: !s.songEnabled });
    await bot2.sendMessage(chatId, ns.songEnabled ? `\u2705 \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0623\u063A\u0627\u0646\u064A \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.songCmd} \u0641\u064A\u0631\u0648\u0632 2*` : `\u274C \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0623\u063A\u0627\u0646\u064A \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "song"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_ai") {
    const ns = saveMyMsgsSettings(userId, { aiEnabled: !s.aiEnabled });
    await bot2.sendMessage(chatId, ns.aiEnabled ? `\u2705 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.aiCmd} \u0645\u0627 \u0647\u0648 \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A*` : `\u274C \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "ai"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_del") {
    const ns = saveMyMsgsSettings(userId, { delEnabled: !s.delEnabled });
    await bot2.sendMessage(chatId, ns.delEnabled ? `\u2705 \u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.delCmd} 5*` : `\u274C \u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "del"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_aiimg") {
    const ns = saveMyMsgsSettings(userId, { aiImgEnabled: !s.aiImgEnabled });
    await bot2.sendMessage(chatId, ns.aiImgEnabled ? `\u2705 \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u0631 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.aiImgCmd} \u063A\u0631\u0648\u0628 \u0627\u0644\u0634\u0645\u0633*` : `\u274C \u062A\u0648\u0644\u064A\u062F \u0627\u0644\u0635\u0648\u0631 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "aiimg"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_film") {
    const ns = saveMyMsgsSettings(userId, { filmEnabled: !s.filmEnabled });
    await bot2.sendMessage(chatId, ns.filmEnabled ? `\u2705 \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u0644\u0645 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0645\u062B\u0627\u0644: *${ns.filmCmd} inception*` : `\u274C \u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u0644\u0645 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "film"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_statuscp") {
    const ns = saveMyMsgsSettings(userId, { statusCopyEnabled: !s.statusCopyEnabled });
    await bot2.sendMessage(chatId, ns.statusCopyEnabled ? `\u2705 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0627\u0644\u062D\u0627\u0644\u0629 \u0628\u0640 *${ns.statusCopyCmd}*` : `\u274C \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "statuscp"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_statusas") {
    const ns = saveMyMsgsSettings(userId, { statusAutoSave: !(s.statusAutoSave ?? false) });
    const isOn = ns.statusAutoSave;
    await bot2.sendMessage(chatId,
      isOn
        ? "✅ *الحفظ التلقائي للحالات مفعّل*\n\nكل حالة وسائط (صور/فيديو) تصلك ستُرسَل تلقائياً لمحادثتك الخاصة\n\n⚠️ تأكد أن البوت مرتبط برقمك"
        : "❌ الحفظ التلقائي للحالات معطّل",
      { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "statusas"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }
    );
    return;
  }
  if (data === "mymsgs_toggle_spam") {
    const ns = saveMyMsgsSettings(userId, { spamEnabled: !(s.spamEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.spamEnabled ? `\u2705 \u0633\u0628\u0627\u0645 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.spamCmd || "!sp"}*` : `\u274C \u0633\u0628\u0627\u0645 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "spam"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_translate") {
    const ns = saveMyMsgsSettings(userId, { translateEnabled: !(s.translateEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.translateEnabled ? `\u2705 \u0627\u0644\u062A\u0631\u062C\u0645\u0629 \u0645\u0641\u0639\u0651\u0644\u0629 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.translateCmd || "!tr"}*` : `\u274C \u0627\u0644\u062A\u0631\u062C\u0645\u0629 \u0645\u0639\u0637\u0651\u0644\u0629`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "translate"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_joke") {
    const ns = saveMyMsgsSettings(userId, { jokeEnabled: !(s.jokeEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.jokeEnabled ? `\u2705 \u0646\u0643\u062A\u0629 \u0645\u0641\u0639\u0651\u0644\u0629 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.jokeCmd || "!joke"}*` : `\u274C \u0646\u0643\u062A\u0629 \u0645\u0639\u0637\u0651\u0644\u0629`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "joke"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_wiki") {
    const ns = saveMyMsgsSettings(userId, { wikiEnabled: !(s.wikiEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.wikiEnabled ? `\u2705 \u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.wikiCmd || "!wiki"}*` : `\u274C \u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "wiki"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_sticker") {
    const ns = saveMyMsgsSettings(userId, { stickerEnabled: !(s.stickerEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.stickerEnabled ? `\u2705 \u0633\u062A\u064A\u0643\u0631 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.stickerCmd || "!sticker"}*` : `\u274C \u0633\u062A\u064A\u0643\u0631 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "sticker"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_show_audiost" || data === "mymsgs_toggle_audiosticker") {
    const ns = data === "mymsgs_toggle_audiosticker"
      ? saveMyMsgsSettings(userId, { audioStickerEnabled: !(s.audioStickerEnabled ?? false) })
      : s;
    const enabled = ns.audioStickerEnabled ?? false;
    const cmd = ns.audioStickerCmd || "!as";
    const text =
      `\uD83C\uDFB5 *\u0645\u0644\u0635\u0642 \u0628\u0635\u0648\u062A (Audio Sticker)*\n\n` +
      `\u0627\u0644\u062D\u0627\u0644\u0629: ${enabled ? "\u2705 \u0645\u0641\u0639\u0651\u0644" : "\u26D4 \u0645\u0639\u0637\u0651\u0644"}\n` +
      `\u0627\u0644\u0623\u0645\u0631: *${cmd}*\n\n` +
      `*\u0637\u0631\u064A\u0642\u0629 \u0627\u0644\u0627\u0633\u062A\u062E\u062F\u0627\u0645:*\n` +
      `1\uFE0F\u20E3 \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0635\u0648\u062A\u064A\u0629 \u0628\u0640 \`${cmd}\` \u0644\u062D\u0641\u0638 \u0630\u0644\u0643 \u0627\u0644\u0635\u0648\u062A \u0644\u0644\u0645\u062D\u0627\u062F\u062B\u0629.\n` +
      `2\uFE0F\u20E3 \u0623\u0631\u0633\u0644 \u0645\u0644\u0635\u0642\u0627\u064B/\u0635\u0648\u0631\u0629/\u0641\u064A\u062F\u064A\u0648 \u0645\u0639 \u0627\u0644\u0623\u0645\u0631 (\u0623\u0648 \u0631\u062F\u0651 \u0639\u0644\u064A\u0647 \u0628\u0627\u0644\u0623\u0645\u0631) \u0644\u064A\u064F\u0631\u0633\u0644 \u0645\u0644\u0635\u0642\u0627\u064B \u0628\u0635\u0648\u062A.\n` +
      `\u23F1 \u0645\u062F\u0629 \u0627\u0644\u0641\u064A\u062F\u064A\u0648 \u0627\u0644\u062D\u0627\u0644\u064A\u0629: *${Number(s.stickerMins) || 10} \u062B\u0627\u0646\u064A\u0629* (\u064A\u064F\u0642\u0635\u0651 \u0627\u0644\u0641\u064A\u062F\u064A\u0648 \u0648\u064A\u064F\u0628\u0642\u0649 \u0635\u0648\u062A\u0647 \u0627\u0644\u0623\u0635\u0644\u064A).\n` +
      `3\uFE0F\u20E3 \u064A\u0639\u0645\u0644 \u0627\u0644\u0635\u0648\u062A \u0639\u0644\u0649 \u062A\u0637\u0628\u064A\u0642 \u0627\u0644\u062C\u0648\u0627\u0644 (Android/iOS) \u2014 \u0648\u0627\u062A\u0633\u0627\u0628 \u0648\u064A\u0628 \u0644\u0627 \u064A\u0634\u063A\u0651\u0644\u0647.\n\n` +
      `\u2139\uFE0F \u0625\u0646 \u0644\u0645 \u062A\u062D\u0641\u0638 \u0635\u0648\u062A\u0627\u064B \u0641\u0633\u064A\u064F\u0633\u062A\u062E\u062F\u0645 \u0635\u0648\u062A \u0627\u0641\u062A\u0631\u0627\u0636\u064A \u0642\u0635\u064A\u0631.`;
    await bot2.sendMessage(chatId, text, {
      parse_mode: "Markdown",
      reply_markup: {
        inline_keyboard: [
          [{ text: enabled ? "\u274C \u0625\u064A\u0642\u0627\u0641 \u0627\u0644\u0645\u064A\u0632\u0629" : "\u2705 \u062A\u0634\u063A\u064A\u0644 \u0627\u0644\u0645\u064A\u0632\u0629", callback_data: "mymsgs_toggle_audiosticker" }],
          [{ text: `\u23F1 \u0645\u062F\u0629 \u0627\u0644\u0645\u0644\u0635\u0642 \u0627\u0644\u0645\u062A\u062D\u0631\u0643 (${Number(s.stickerMins) || 10}\u062B)`, callback_data: "mymsgs_sticker_mins" }],
          [{ text: "\u270F\uFE0F \u062A\u063A\u064A\u064A\u0631 \u0627\u0644\u0623\u0645\u0631", callback_data: "mymsgs_edit_audiosticker_cmd" }],
          [{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639", callback_data: "mymsgs_menu" }],
        ],
      },
    });
    return;
  }
  // [STICKER v8.61.0] اختيار مدة الملصق المتحرك من الفيديو
  if (data === "mymsgs_sticker_mins") {
    const options = [3, 5, 7, 10, 12, 15];
    const rows = [];
    for (let i = 0; i < options.length; i += 3) {
      rows.push(options.slice(i, i + 3).map((sec) => ({
        text: (Number(s.stickerMins) || 10) === sec ? `\u2705 ${sec}\u062B` : `${sec}\u062B`,
        callback_data: `mymsgs_set_sticker_mins_${sec}`,
      })));
    }
    await bot2.sendMessage(chatId,
      `\u23F1 *\u0645\u062F\u0629 \u0627\u0644\u0645\u0644\u0635\u0642 \u0627\u0644\u0645\u062A\u062D\u0631\u0643*\n\n` +
      `\u0627\u062E\u062A\u0631 \u0643\u0645 \u062B\u0627\u0646\u064A\u0629 \u062A\u0631\u064A\u062F \u0645\u0646 \u0627\u0644\u0641\u064A\u062F\u064A\u0648 \u0641\u064A \u0627\u0644\u0645\u0644\u0635\u0642 (\u0648\u0627\u062A\u0633\u0627\u0628 \u064A\u0642\u0628\u0644 \u0645\u0646 3 \u0625\u0644\u0649 15).\n` +
      `\u0627\u0644\u062D\u0627\u0644\u064A: *${Number(s.stickerMins) || 10} \u062B\u0627\u0646\u064A\u0629*`,
      { parse_mode: "Markdown", reply_markup: { inline_keyboard: [...rows, [{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639", callback_data: "mymsgs_show_audiost" }]] } });
    return;
  }
  if (data.startsWith("mymsgs_set_sticker_mins_")) {
    const sec = Math.max(3, Math.min(15, Number(data.slice("mymsgs_set_sticker_mins_".length)) || 10));
    const ns = saveMyMsgsSettings(userId, { stickerMins: sec });
    await bot2.sendMessage(chatId, `\u2705 \u0645\u062F\u0629 \u0627\u0644\u0645\u0644\u0635\u0642 \u0627\u0644\u0645\u062A\u062D\u0631\u0643: *${ns.stickerMins || sec} \u062B\u0627\u0646\u064A\u0629*`, { parse_mode: "Markdown" });
    return;
  }
  if (data === "mymsgs_toggle_locate") {
    const ns = saveMyMsgsSettings(userId, { locateEnabled: !(s.locateEnabled ?? false) });
    await bot2.sendMessage(chatId, ns.locateEnabled ? `\u2705 \u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0627\u0644\u0623\u0645\u0631: *${ns.locateCmd || "/locate"}*` : `\u274C \u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "locate"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  const editMap = {
    mymsgs_edit_audiosticker_cmd: { field: "audioStickerCmd", label: "ملصق بصوت", example: "!as" },
    mymsgs_edit_removebg_cmd: {field:"removeBgCmd",label:"إزالة خلفية الصورة",example:"/قص"},
    mymsgs_edit_pic_cmd:      { field: "profilePicCmd",    label: "\u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644",    example: "/pic \u0623\u0648 \u0635\u0648\u0631\u0629" },
    mymsgs_edit_gm_cmd:       { field: "exportMembersCmd", label: "\u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621", example: "/members \u0623\u0648 \u0623\u0639\u0636\u0627\u0621" },
    mymsgs_edit_copy_cmd:     { field: "copyCmd",          label: "\u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644",    example: "/resend \u0623\u0648 \u0643\u0631\u0631" },
    mymsgs_edit_img_cmd:      { field: "imgCmd",           label: "\u0628\u062D\u062B \u0627\u0644\u0635\u0648\u0631",          example: "/img \u0623\u0648 \u0635\u0648\u0631" },
    mymsgs_edit_vid_cmd:      { field: "vidCmd",           label: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648",     example: "/vid \u0623\u0648 \u0641\u064A\u062F\u064A\u0648" },
    mymsgs_edit_tiktok_cmd:   { field: "tiktokCmd",        label: "\u062A\u064A\u0643 \u062A\u0648\u0643",           example: "/tiktok \u0623\u0648 tt" },
    mymsgs_edit_song_cmd:     { field: "songCmd",          label: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0623\u063A\u0627\u0646\u064A",     example: "/song \u0623\u0648 \u0627\u063A\u0646\u064A\u0629" },
    mymsgs_edit_ai_cmd:       { field: "aiCmd",            label: "\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A",     example: "/ai \u0623\u0648 \u0630\u0643\u0627\u0621" },
    mymsgs_edit_del_cmd:      { field: "delCmd",           label: "\u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644",      example: "/del \u0623\u0648 \u062D\u0630\u0641" },
    mymsgs_edit_aiimg_cmd:    { field: "aiImgCmd",         label: "\u062A\u0648\u0644\u064A\u062F \u0635\u0648\u0631\u0629 AI",    example: "/\u0635\u0648\u0631\u0629 \u0623\u0648 img-ai" },
    mymsgs_edit_film_cmd:     { field: "filmCmd",          label: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u0644\u0645",       example: "/film \u0623\u0648 \u0641\u064A\u0644\u0645" },
    mymsgs_edit_statuscp_cmd: { field: "statusCopyCmd",    label: "\u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629",     example: "/\u062D\u0627\u0644\u0629 \u0623\u0648 status" },
    mymsgs_edit_spam_cmd:     { field: "spamCmd",          label: "\u0633\u0628\u0627\u0645/\u0641\u0644\u0648\u062F",        example: "!sp" },
    mymsgs_edit_translate_cmd:{ field: "translateCmd",     label: "\u0627\u0644\u062A\u0631\u062C\u0645\u0629",             example: "!tr" },
    mymsgs_edit_joke_cmd:     { field: "jokeCmd",          label: "\u0646\u0643\u062A\u0629",               example: "!joke" },
    mymsgs_edit_wiki_cmd:     { field: "wikiCmd",          label: "\u0648\u064A\u0643\u064A\u0628\u064A\u062F\u064A\u0627",         example: "!wiki" },
    mymsgs_edit_sticker_cmd:  { field: "stickerCmd",       label: "\u0633\u062A\u064A\u0643\u0631",             example: "!sticker" },
    mymsgs_edit_locate_cmd:   { field: "locateCmd",        label: "\u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639",      example: "/locate \u0623\u0648 /track" },
    mymsgs_edit_cod_cmd:      { field: "codCmd",           label: "\u0631\u0628\u0637 \u0631\u0642\u0645 \u0648\u0627\u062A\u0633\u0622\u0628",      example: "/cod \u0623\u0648 cod" },
    mymsgs_edit_stt_cmd:      { field: "sttCmd",           label: "\u0635\u0648\u062A\u2190\u0646\u0635 (\u062A\u0641\u0631\u064A\u063A)",  example: "/\u0646\u0635 \u0623\u0648 /transcribe" },
    mymsgs_edit_tts_cmd:      { field: "ttsCmd",           label: "\u0646\u0635\u2190\u0635\u0648\u062A (\u0646\u0637\u0642)",     example: "/\u0635\u0648\u062A \u0623\u0648 /speak" }
  };
  if (data === "mymsgs_show_cod") {
    const sub = myMsgsFeatureSubMenu(s, "cod");
    if (sub) { await bot2.sendMessage(chatId, sub.text, { parse_mode: "Markdown", reply_markup: sub.keyboard }); }
    return;
  }
  if (data === "mymsgs_toggle_cod") {
    const ns = saveMyMsgsSettings(userId, { codEnabled: !(s.codEnabled !== false) });
    const codActive = ns.codEnabled !== false;
    await bot2.sendMessage(chatId, codActive ? `\u2705 \u0623\u0645\u0631 *${ns.codCmd || "/cod"}* \u0645\u064F\u0641\u0639\u064E\u0651\u0644 \u2014 \u0627\u0643\u062A\u0628 \u0645\u0646 \u0648\u0627\u062A\u0633\u0622\u0628: ${ns.codCmd || "/cod"} 249XXXXXXXXX` : `\u274C \u0623\u0645\u0631 \u0631\u0628\u0637 \u0627\u0644\u0631\u0642\u0645 \u0645\u064F\u0639\u0637\u064E\u0651\u0644`, { parse_mode: "Markdown", reply_markup: (() => { try { const sub = myMsgsFeatureSubMenu(ns, "cod"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })() });
    return;
  }
  if (data === "mymsgs_toggle_stt") {
    const ns = saveMyMsgsSettings(userId, { sttEnabled: !(s.sttEnabled ?? true) });
    await bot2.sendMessage(chatId, ns.sttEnabled ? `\u2705 \u0635\u0648\u062A\u2190\u0646\u0635 \u0645\u0641\u0639\u0651\u0644 \u2014 \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0635\u0648\u062A\u064A\u0629 \u0628\u0640 *${ns.sttCmd || "/\u0646\u0635"}*` : `\u274C \u0635\u0648\u062A\u2190\u0646\u0635 \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "stt"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_toggle_tts") {
    const ns = saveMyMsgsSettings(userId, { ttsEnabled: !(s.ttsEnabled ?? true) });
    await bot2.sendMessage(chatId, ns.ttsEnabled ? `\u2705 \u0646\u0635\u2190\u0635\u0648\u062A \u0645\u0641\u0639\u0651\u0644 \u2014 \u0631\u062F\u0651 \u0639\u0644\u0649 \u0631\u0633\u0627\u0644\u0629 \u0646\u0635\u064A\u0629 \u0628\u0640 *${ns.ttsCmd || "/\u0635\u0648\u062A"}*` : `\u274C \u0646\u0635\u2190\u0635\u0648\u062A \u0645\u0639\u0637\u0651\u0644`, { parse_mode: "Markdown", reply_markup: ((() => { try { const sub = myMsgsFeatureSubMenu(ns, "tts"); return sub ? sub.keyboard : myMsgsMenuKeyboard(ns); } catch(e) { return myMsgsMenuKeyboard(ns); } })()) }); return;
  }
  if (data === "mymsgs_link_code") {
    // [PAIRING-UNIFIED-BOT] ابدأ جلسة pairing الجديدة نفسها التي يستخدمها الويب.
    const { setState: setState3 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setState3(userId, "awaiting_link_phone");
    await bot2.sendMessage(chatId, "🔗 *رمز ربط رقم جديد*\n\nأرسل رقم الهاتف المراد ربطه (مع كود الدولة):\nمثال: `966501234567`", { parse_mode: "Markdown", reply_markup: _deps.cancelKeyboard() });
    return;
  }  // PATCH_NEW_FEATURES_v1_APPLIED
  if (data === "mymsgs_show_codes") {
    const codes = s.customCodes || [];
    const rows = codes.map((cc) => [{ text: (cc.enabled !== false ? "\u2705" : "\u274C") + " " + cc.trigger.slice(0,22) + " (" + (cc.matchType||"exact") + ")", callback_data: "mymsgs_code_view_" + cc.id }]);
    rows.push([{ text: "\u2795 \u0625\u0636\u0627\u0641\u0629 \u0643\u0648\u062F \u062C\u062F\u064A\u062F", callback_data: "mymsgs_codes_add" }]);
    rows.push([{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639 \u0644\u0644\u0642\u0627\u0626\u0645\u0629", callback_data: "menu_mymsgs" }]);
    await bot2.sendMessage(chatId, "\u26A1 *\u0627\u0644\u0623\u0643\u0648\u0627\u062F \u0627\u0644\u062E\u0627\u0635\u0629*\n\n\u0647\u064A \u0623\u0648\u0627\u0645\u0631 \u062A\u0643\u062A\u0628\u0647\u0627 *\u0623\u0646\u062A* \u0641\u064A \u0623\u064A \u0645\u062D\u0627\u062F\u062B\u0629 \u0648\u0627\u062A\u0633\u0622\u0628 \u0641\u064A\u0631\u0633\u0644 \u0627\u0644\u0628\u0648\u062A \u0631\u062F\u0627\u064B \u0645\u062D\u062F\u062F\u0627\u064B.\n\n\u0639\u062F\u062F \u0627\u0644\u0623\u0643\u0648\u0627\u062F: " + codes.length, { parse_mode: "Markdown", reply_markup: { inline_keyboard: rows } }); return;
  }
  if (data.startsWith("mymsgs_code_view_")) {
    const codeId2 = data.replace("mymsgs_code_view_", "");
    const codes2 = s.customCodes || [];
    const cc2 = codes2.find((x) => x.id === codeId2);
    if (!cc2) { await bot2.sendMessage(chatId, "\u274C \u0627\u0644\u0643\u0648\u062F \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F"); return; }
    const mtMap = { exact: "\u062A\u0637\u0627\u0628\u0642 \u062A\u0627\u0645", contains: "\u064A\u062D\u062A\u0648\u064A \u0639\u0644\u0649", starts: "\u064A\u0628\u062F\u0623 \u0628\u0640", ends: "\u064A\u0646\u062A\u0647\u064A \u0628\u0640" };
    const rtMap = { text: "\u0646\u0635 \u062B\u0627\u0628\u062A", rotating: "\u0645\u062A\u0646\u0627\u0648\u0628", ai: "\u0630\u0643\u0627\u0621 \u0627\u0635\u0637\u0646\u0627\u0639\u064A", image: "\u0635\u0648\u0631\u0629" };
    await bot2.sendMessage(chatId, "\u26A1 *\u0643\u0648\u062F: " + cc2.trigger + "*\n\uD83D\uDD0D \u0627\u0644\u062A\u0637\u0627\u0628\u0642: " + (mtMap[cc2.matchType] || cc2.matchType || "exact") + "\n\uD83D\uDCDD \u0627\u0644\u0631\u062F: " + (rtMap[cc2.replyType] || cc2.replyType || "text") + "\n\u0627\u0644\u062D\u0627\u0644\u0629: " + (cc2.enabled !== false ? "\uD83D\uDFE2 \u0645\u064F\u0641\u0639\u064E\u0651\u0644" : "\uD83D\uDD34 \u0645\u064F\u0639\u0637\u064E\u0651\u0644"), { parse_mode: "Markdown", reply_markup: { inline_keyboard: [
      [{ text: cc2.enabled !== false ? "\uD83D\uDD34 \u0625\u064A\u0642\u0627\u0641" : "\uD83D\uDFE2 \u062A\u0634\u063A\u064A\u0644", callback_data: "mymsgs_code_toggle_" + codeId2 }],
      [{ text: "\uD83D\uDDD1\uFE0F \u062D\u0630\u0641 \u0627\u0644\u0643\u0648\u062F", callback_data: "mymsgs_code_del_" + codeId2 }],
      [{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639 \u0644\u0644\u0623\u0643\u0648\u0627\u062F", callback_data: "mymsgs_show_codes" }]
    ] } }); return;
  }
  if (data.startsWith("mymsgs_code_toggle_")) {
    const codeId3 = data.replace("mymsgs_code_toggle_", "");
    const codes3 = s.customCodes || [];
    const cc3 = codes3.find((x) => x.id === codeId3);
    if (!cc3) { await bot2.sendMessage(chatId, "\u274C \u0627\u0644\u0643\u0648\u062F \u063A\u064A\u0631 \u0645\u0648\u062C\u0648\u062F"); return; }
    cc3.enabled = cc3.enabled === false;
    saveMyMsgsSettings(userId, { customCodes: codes3 });
    await bot2.sendMessage(chatId, (cc3.enabled ? "\uD83D\uDFE2 \u0645\u064F\u0641\u0639\u064E\u0651\u0644" : "\uD83D\uDD34 \u0645\u064F\u0639\u0637\u064E\u0651\u0644") + " \u0627\u0644\u0643\u0648\u062F: " + cc3.trigger, { reply_markup: { inline_keyboard: [
      [{ text: cc3.enabled ? "\uD83D\uDD34 \u0625\u064A\u0642\u0627\u0641" : "\uD83D\uDFE2 \u062A\u0634\u063A\u064A\u0644", callback_data: "mymsgs_code_toggle_" + codeId3 }],
      [{ text: "\uD83D\uDDD1\uFE0F \u062D\u0630\u0641", callback_data: "mymsgs_code_del_" + codeId3 }],
      [{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639 \u0644\u0644\u0623\u0643\u0648\u0627\u062F", callback_data: "mymsgs_show_codes" }]
    ] } }); return;
  }
  if (data.startsWith("mymsgs_code_del_")) {
    const codeId4 = data.replace("mymsgs_code_del_", "");
    const filtered4 = (s.customCodes || []).filter((x) => x.id !== codeId4);
    saveMyMsgsSettings(userId, { customCodes: filtered4 });
    await bot2.sendMessage(chatId, "\uD83D\uDDD1\uFE0F \u062A\u0645 \u062D\u0630\u0641 \u0627\u0644\u0643\u0648\u062F \u0628\u0646\u062C\u0627\u062D.", { reply_markup: { inline_keyboard: [[{ text: "\u25C0\uFE0F \u0631\u062C\u0648\u0639 \u0644\u0644\u0623\u0643\u0648\u0627\u062F", callback_data: "mymsgs_show_codes" }]] } }); return;
  }
  if (data === "mymsgs_codes_add") {
    const { setState: setStateCA } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setStateCA(userId, "mymsgs_code_step1");
    await bot2.sendMessage(chatId, "\u26A1 *\u0625\u0636\u0627\u0641\u0629 \u0643\u0648\u062F \u062E\u0627\u0635 \u2014 \u0627\u0644\u062E\u0637\u0648\u0629 1/4*\n\n\u0623\u0631\u0633\u0644 \u0646\u0635 \u0627\u0644\u0643\u0648\u062F \u0627\u0644\u0630\u064A \u0633\u062A\u0643\u062A\u0628\u0647 \u0641\u064A \u0648\u0627\u062A\u0633\u0622\u0628\n\n\u0645\u062B\u0627\u0644: !terHeb \u0623\u0648 !msaeda", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "\u274C \u0625\u0644\u063A\u0627\u0621", callback_data: "mymsgs_show_codes" }]] } }); return;
  }
  if (data.startsWith("mymsgs_code_mt_")) {
    const { getState: getStateCM, setState: setStateCM } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    const stCM = getStateCM(userId);
    const mt = data.replace("mymsgs_code_mt_", "");
    setStateCM(userId, "mymsgs_code_step3", Object.assign({}, stCM && stCM.data || {}, { matchType: mt }));
    await bot2.sendMessage(chatId, "\u26A1 *\u0627\u0644\u062E\u0637\u0648\u0629 3/4:* \u0627\u062E\u062A\u0631 \u0646\u0648\u0639 \u0627\u0644\u0631\u062F:", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [
      [{ text: "\uD83D\uDCDD \u0646\u0635 \u062B\u0627\u0628\u062A", callback_data: "mymsgs_code_rt_text" }],
      [{ text: "\uD83D\uDD04 \u0645\u062A\u0646\u0627\u0648\u0628 (\u0639\u062F\u0629 \u0631\u062F\u0648\u062F)", callback_data: "mymsgs_code_rt_rotating" }],
      [{ text: "\uD83E\uDD16 \u0630\u0643\u0627\u0621 \u0627\u0635\u0637\u0646\u0627\u0639\u064A", callback_data: "mymsgs_code_rt_ai" }],
      [{ text: "\uD83D\uDDBC\uFE0F \u0635\u0648\u0631\u0629 (\u0628\u062D\u062B \u062A\u0644\u0642\u0627\u0626\u064A)", callback_data: "mymsgs_code_rt_image" }],
      [{ text: "\u274C \u0625\u0644\u063A\u0627\u0621", callback_data: "mymsgs_show_codes" }]
    ] } }); return;
  }
  if (data.startsWith("mymsgs_code_rt_")) {
    const { getState: getStateCR, setState: setStateCR } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    const stCR = getStateCR(userId);
    const rt = data.replace("mymsgs_code_rt_", "");
    setStateCR(userId, "mymsgs_code_step4", Object.assign({}, stCR && stCR.data || {}, { replyType: rt }));
    const rtHints = { text: "\u0623\u0631\u0633\u0644 \u0646\u0635 \u0627\u0644\u0631\u062F:", rotating: "\u0623\u0631\u0633\u0644 \u0627\u0644\u0631\u062F\u0648\u062F \u0645\u0641\u0635\u0648\u0644\u0629 \u0628\u0640 ||\n\u0645\u062B\u0627\u0644: \u0623\u0647\u0644\u0627\u064B!||\u0645\u0631\u062D\u0628\u0627\u064B!||\u0647\u0644\u0627 \u0648\u0633\u0647\u0644\u0627!", ai: "\u0623\u0631\u0633\u0644 \u062A\u0639\u0644\u064A\u0645\u0627\u062A \u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A \u0623\u0648 \u0623\u0631\u0633\u0644 - \u0644\u0644\u0627\u0641\u062A\u0631\u0627\u0636\u064A:", image: "\u0623\u0631\u0633\u0644 \u0643\u0644\u0645\u0629 \u0627\u0644\u0628\u062D\u062B \u0639\u0646 \u0627\u0644\u0635\u0648\u0631\u0629:" };
    await bot2.sendMessage(chatId, "\u26A1 *\u0627\u0644\u062E\u0637\u0648\u0629 4/4:* " + (rtHints[rt] || "\u0623\u0631\u0633\u0644 \u0645\u062D\u062A\u0648\u0649 \u0627\u0644\u0631\u062F:"), { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "\u274C \u0625\u0644\u063A\u0627\u0621", callback_data: "mymsgs_show_codes" }]] } }); return;
  }
  if (editMap[data]) {
    const { field, label, example } = editMap[data];
    const { setState: setState2 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setState2(userId, "mymsgs_edit_cmd", { field });
    await bot2.sendMessage(chatId, `\u270F\uFE0F *\u062A\u063A\u064A\u064A\u0631 \u0643\u0644\u0645\u0629: ${label}*\n\n\u0627\u0644\u062D\u0627\u0644\u064A: \`${s[field]}\`\n\n\u0623\u0631\u0633\u0644 \u0627\u0644\u0643\u0644\u0645\u0629 \u0627\u0644\u062C\u062F\u064A\u062F\u0629 (\u0645\u062B\u0627\u0644: \`${example}\`):`, { parse_mode: "Markdown", reply_markup: _deps.cancelKeyboard() }); return;
  }
}

export async function handleMyMsgsTextInput(bot2, chatId, userId, text, state) {
  if (state.state === "awaiting_link_phone") {
    const phone = text.replace(/\D/g, "");
    if (!phone || phone.length < 7 || phone.length > 15) {
      await bot2.sendMessage(chatId, "❌ رقم غير صحيح", { reply_markup: _deps.cancelKeyboard() });
      return true;
    }
    const { clearState: clearStateLink } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    clearStateLink(userId);
    try {
      if (typeof _deps.startPairingSession !== "function") throw Error("مسار ربط واتساب غير متاح حالياً");
      await _deps.startPairingSession(userId, chatId, phone);
    } catch (e) {
      await bot2.sendMessage(chatId, `❌ خطأ في بدء جلسة الربط: ${e.message}`);
    }
    return true;
  }  if (state.state === "mymsgs_rc_input") {
    const handled = await handleReactCopyInput(bot2, chatId, userId, text, state);
    if (handled) return true;
  }
  if (state.state === "mymsgs_code_step1") {
    const trigger = text.trim();
    if (!trigger) { await bot2.sendMessage(chatId, "\u26A0\uFE0F \u0646\u0635 \u0627\u0644\u0643\u0648\u062F \u0644\u0627 \u064A\u0645\u0643\u0646 \u0623\u0646 \u064A\u0643\u0648\u0646 \u0641\u0627\u0631\u063A\u0627\u064B"); return true; }
    const { setState: setStateW2 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    setStateW2(userId, "mymsgs_code_step2", { trigger });
    await bot2.sendMessage(chatId, "\u26A1 *\u0627\u0644\u062E\u0637\u0648\u0629 2/4:* \u0627\u0644\u0643\u0648\u062F: " + trigger + "\n\n\u0627\u062E\u062A\u0631 \u0646\u0648\u0639 \u0627\u0644\u062A\u0637\u0627\u0628\u0642:", { parse_mode: "Markdown", reply_markup: { inline_keyboard: [
      [{ text: "\uD83C\uDFAF \u062A\u0637\u0627\u0628\u0642 \u062A\u0627\u0645", callback_data: "mymsgs_code_mt_exact" }, { text: "\uD83D\uDD0D \u064A\u062D\u062A\u0648\u064A \u0639\u0644\u0649", callback_data: "mymsgs_code_mt_contains" }],
      [{ text: "\u25B6\uFE0F \u064A\u0628\u062F\u0623 \u0628\u0640", callback_data: "mymsgs_code_mt_starts" }, { text: "\u25C0\uFE0F \u064A\u0646\u062A\u0647\u064A \u0628\u0640", callback_data: "mymsgs_code_mt_ends" }],
      [{ text: "\u274C \u0625\u0644\u063A\u0627\u0621", callback_data: "mymsgs_show_codes" }]
    ] } }); return true;
  }
  if (state.state === "mymsgs_code_step4") {
    const content4 = text.trim();
    if (!content4) { await bot2.sendMessage(chatId, "\u26A0\uFE0F \u0627\u0644\u0645\u062D\u062A\u0648\u0649 \u0644\u0627 \u064A\u0645\u0643\u0646 \u0623\u0646 \u064A\u0643\u0648\u0646 \u0641\u0627\u0631\u063A\u0627\u064B"); return true; }
    const { clearState: clearStateW4 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
    const { trigger: trW4, matchType: mtW4, replyType: rtW4 } = state.data || {};
    const newCode4 = {
      id: Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      trigger: trW4 || "",
      matchType: mtW4 || "exact",
      replyType: rtW4 || "text",
      replyContent: content4,
      enabled: true
    };
    const existingCodes4 = getMyMsgsSettings(_deps.getUser(userId)).customCodes || [];
    saveMyMsgsSettings(userId, { customCodes: [...existingCodes4, newCode4] });
    clearStateW4(userId);
    const mtLbl = { exact: "\u062A\u0637\u0627\u0628\u0642 \u062A\u0627\u0645", contains: "\u064A\u062D\u062A\u0648\u064A \u0639\u0644\u0649", starts: "\u064A\u0628\u062F\u0623 \u0628\u0640", ends: "\u064A\u0646\u062A\u0647\u064A \u0628\u0640" };
    const rtLbl = { text: "\u0646\u0635 \u062B\u0627\u0628\u062A", rotating: "\u0645\u062A\u0646\u0627\u0648\u0628", ai: "\u0630\u0643\u0627\u0621 \u0627\u0635\u0637\u0646\u0627\u0639\u064A", image: "\u0635\u0648\u0631\u0629" };
    await bot2.sendMessage(chatId, "\u2705 *\u062A\u0645 \u062D\u0641\u0638 \u0627\u0644\u0643\u0648\u062F \u0628\u0646\u062C\u0627\u062D!*\n\n\uD83D\uDCCC \u0627\u0644\u0643\u0648\u062F: " + newCode4.trigger + "\n\uD83D\uDD0D \u0627\u0644\u062A\u0637\u0627\u0628\u0642: " + (mtLbl[newCode4.matchType] || newCode4.matchType) + "\n\uD83D\uDCDD \u0627\u0644\u0631\u062F: " + (rtLbl[newCode4.replyType] || newCode4.replyType), { parse_mode: "Markdown", reply_markup: { inline_keyboard: [[{ text: "\u26A1 \u0627\u0644\u0623\u0643\u0648\u0627\u062F \u0627\u0644\u062E\u0627\u0635\u0629", callback_data: "mymsgs_show_codes" }]] } });
    return true;
  }
  if (state.state !== "mymsgs_edit_cmd") return false;
  const field = state.data?.field;
  if (!field) return false;
  const cmd = text.trim();
  if (!cmd) {
    await bot2.sendMessage(chatId, "\u274C \u0627\u0644\u0643\u0644\u0645\u0629 \u0644\u0627 \u064A\u0645\u0643\u0646 \u0623\u0646 \u062A\u0643\u0648\u0646 \u0641\u0627\u0631\u063A\u0629", { reply_markup: _deps.cancelKeyboard() });
    return true;
  }
  const { clearState: clearState2 } = await Promise.resolve().then(() => (_deps.init_state(), _deps.state_exports));
  const ns = saveMyMsgsSettings(userId, { [field]: cmd });
  clearState2(userId);
  const labels = {
    removeBgCmd: "إزالة خلفية الصورة",
    profilePicCmd: "\u0635\u0648\u0631\u0629 \u0627\u0644\u0628\u0631\u0648\u0641\u0627\u064A\u0644",
    exportMembersCmd: "\u062A\u0635\u062F\u064A\u0631 \u0627\u0644\u0623\u0639\u0636\u0627\u0621",
    copyCmd: "\u0625\u0639\u0627\u062F\u0629 \u0627\u0644\u0625\u0631\u0633\u0627\u0644",
    imgCmd: "\u0628\u062D\u062B \u0627\u0644\u0635\u0648\u0631",
    vidCmd: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u062F\u064A\u0648",
    tiktokCmd: "\u062A\u064A\u0643 \u062A\u0648\u0643",
    songCmd: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0623\u063A\u0627\u0646\u064A",
    aiCmd: "\u0627\u0644\u0630\u0643\u0627\u0621 \u0627\u0644\u0627\u0635\u0637\u0646\u0627\u0639\u064A",
    delCmd: "\u062D\u0630\u0641 \u0627\u0644\u0631\u0633\u0627\u0626\u0644",
    aiImgCmd: "\u062A\u0648\u0644\u064A\u062F \u0635\u0648\u0631\u0629 AI",
    filmCmd: "\u062A\u0646\u0632\u064A\u0644 \u0627\u0644\u0641\u064A\u0644\u0645",
    statusCopyCmd: "\u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u062D\u0627\u0644\u0629",
    codCmd: "/cod",
    locateCmd: "\u062A\u062A\u0628\u0639 \u0627\u0644\u0645\u0648\u0642\u0639",
  };
  await bot2.sendMessage(chatId, `\u2705 \u062A\u0645 \u062A\u063A\u064A\u064A\u0631 \u0643\u0644\u0645\u0629 *${labels[field] || field}* \u0625\u0644\u0649: \`${cmd}\``, { parse_mode: "Markdown", reply_markup: myMsgsMenuKeyboard(ns) });
  return true;
}

// Do not confuse a WhatsApp LID with an actual phone number.
export function resolveMyMsgsSocketNumber(user,sock){
 const candidates=[sock?.user?.pn,sock?.user?.id,sock?.user?.jid].filter(x=>typeof x==='string'&&!x.endsWith('@lid'));
 for(const candidate of candidates){const digits=candidate.split('@')[0].split(':')[0].replace(/\D/g,'');if(!digits)continue;const match=(user?.whatsappNumbers||[]).find(n=>String(n.number||'').replace(/\D/g,'')===digits);if(match)return match.number;}
 return null;
}
