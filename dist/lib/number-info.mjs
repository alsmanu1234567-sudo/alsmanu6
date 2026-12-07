// dist/lib/number-info.mjs — [NUMBER-INFO v8.67.0]
// ═══════════════════════════════════════════════════════════════════════════════
// يجمع كل معلومات الرقم في تقرير واحد:
//   1) تطبيع + دولة + نوع الخط  (محلي، فوري، بلا شبكة)
//   2) اسم واتساب + وجود الرقم + الوصف + الصورة (عبر السوكت الحيّ)
//   3) جهات الاتصال المحفوظة عند المستخدم (أقوى مصدر للاسم)
//   4) تروكولر (إن كان الحساب مربوطاً)
// ويُخرج تقريراً منظّماً + نصاً جاهزاً لواتساب.
//
// قرار المستخدم (v8.67.0): عند غياب الاسم من كل المصادر ⇒ لا نخترع مصدراً
// ولا ندّعي اسماً. نُخرج «لا يوجد اسم» مع المعلومات التقنية فقط.
// ═══════════════════════════════════════════════════════════════════════════════
import {
  sameName,
  normalizePhone,
  detectCountry,
  detectLineType,
  formatPretty,
  pickBestName,
  confidenceOf,
  levelOf,
  cacheGet,
  cacheSet,
  normalizeDigits,
} from "./number-intel.mjs";
import { truecallerSearch, truecallerStatus } from "./truecaller-client.mjs";

const WA_TIMEOUT_MS = 8000;

function withTimeout(promise, ms, fallback) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; resolve(fallback); } }, ms);
    if (timer.unref) timer.unref();
    Promise.resolve(promise).then(
      (value) => { if (!done) { done = true; clearTimeout(timer); resolve(value); } },
      () => { if (!done) { done = true; clearTimeout(timer); resolve(fallback); } }
    );
  });
}

// ── ① اسم واتساب عبر السوكت ──────────────────────────────────────────────────
export async function whatsappLookup({ sock, digits, contacts = null }) {
  const out = { exists: null, name: null, about: null, photo: null, business: null };
  if (!sock) return out;
  const jid = `${digits}@s.whatsapp.net`;
  const viaOnWhatsApp = await withTimeout(
    (async () => {
      const res = await sock.onWhatsApp?.(digits);
      const first = Array.isArray(res) ? res[0] : res;
      return first ? { exists: Boolean(first.exists), jid: first.jid || jid } : null;
    })(),
    WA_TIMEOUT_MS, null
  );
  if (viaOnWhatsApp) out.exists = viaOnWhatsApp.exists;

  if (out.exists === false) return out;

  const fromContacts = Array.isArray(contacts)
    ? contacts.find((c) => String(c?.jid || "").split("@")[0] === digits || String(c?.id || "").split("@")[0] === digits || String(c?.number || "").replace(/\D/g, "") === digits)
    : null;
  if (fromContacts?.name && String(fromContacts.name).replace(/\D/g, "") !== digits) {
    out.name = String(fromContacts.name).slice(0, 80);
  }

  if (!out.name) {
    const status = await withTimeout(sock.fetchStatus?.(jid), WA_TIMEOUT_MS, null).catch(() => null);
    if (status?.status) out.about = String(status.status).slice(0, 200);
  } else {
    const status = await withTimeout(sock.fetchStatus?.(jid), WA_TIMEOUT_MS, null).catch(() => null);
    if (status?.status) out.about = String(status.status).slice(0, 200);
  }

  const biz = await withTimeout(sock.getBusinessProfile?.(jid), WA_TIMEOUT_MS, null).catch(() => null);
  if (biz && (biz.description || biz.category || biz.email || biz.website)) {
    out.business = {
      description: biz.description ? String(biz.description).slice(0, 200) : null,
      category: biz.category || null,
      email: biz.email || null,
      website: biz.website || null,
      address: biz.address || null,
    };
    if (!out.name && biz.description) out.about = out.about || String(biz.description).slice(0, 200);
  }

  out.photo = await withTimeout(sock.profilePictureUrl?.(jid, "image"), WA_TIMEOUT_MS, null).catch(() => null);
  return out;
}

// ── ② جهات الاتصال المحفوظة ──────────────────────────────────────────────────
function contactsName(contacts, digits) {
  if (!Array.isArray(contacts)) return null;
  for (const c of contacts) {
    const candidates = [c?.jid, c?.id, c?.number, c?.phone];
    for (const cand of candidates) {
      const d = String(cand || "").split("@")[0].replace(/\D/g, "");
      if (d && d === digits && c?.name && String(c.name).replace(/\D/g, "") !== digits) return String(c.name).slice(0, 80);
    }
  }
  return null;
}

// ── ③ التقرير الكامل ─────────────────────────────────────────────────────────
export async function buildNumberInfo({ uid, rawNumber, sock = null, contacts = null, defaultCountry = "249", useTruecaller = true, fetchImpl = null, skipCache = false } = {}) {
  const parsed = normalizePhone(rawNumber, { defaultCountry });
  if (!parsed.ok) {
    const reasons = {
      empty: "أدخل رقماً",
      "not-digits": "الرقم يحتوي محارف غير أرقام",
      "too-short": "الرقم قصير جداً",
      "too-long": "الرقم أطول من المسموح",
      "no-country-code": "أدخل رمز الدولة (مثال +249...)",
      // [v8.79.3] أسباب جديدة للتشخيص الدقيق
      "unknown-country-code": "رمز الدولة غير معروف — أمثلة: +249 السودان · +20 مصر · +966 السعودية",
      "wrong-length": "عدد أرقام الرقم غير صحيح لهذه الدولة — تأكد منه",
      "placeholder-number": "هذا رقم وهمي (كل أرقامه متشابهة أو أصفار) — تحقق منه",
    };
    return { ok: false, reason: parsed.reason, message: reasons[parsed.reason] || "رقم غير صالح" };
  }
  const digits = parsed.digits;
  if (!skipCache) {
    const hit = cacheGet(uid, digits);
    if (hit) return { ...hit, cached: true };
  }

  const country = detectCountry(digits);
  const line = detectLineType(digits, country);
  const pretty = formatPretty(digits);

  // المصادر بالتوازي — كل واحد معزول بحد زمني، فلا يُعطّل الآخر
  const [wa, tc] = await Promise.all([
    whatsappLookup({ sock, digits, contacts }).catch(() => ({ exists: null, name: null, about: null, photo: null, business: null })),
    useTruecaller
      ? withTimeout(truecallerSearch(uid, digits, { fetchImpl, iso: country.iso }), 12000, { ok: false, linked: false, reason: "timeout", message: "تروكولر لم يرد في الوقت المحدد" }).catch(() => ({ ok: false, linked: false, reason: "error", message: "تعذّر البحث في تروكولر" }))
      : Promise.resolve({ ok: false, linked: false, reason: "disabled", message: "البحث في تروكولر معطّل" }),
  ]);

  const savedName = contactsName(contacts, digits);
  const candidates = [
    savedName ? { name: savedName, source: "contact", weight: 3 } : null,
    wa.name ? { name: wa.name, source: "whatsapp", weight: 2 } : null,
    tc.ok && tc.found && tc.name ? { name: tc.name, source: "truecaller", weight: 2 } : null,
  ].filter(Boolean);
  // إزالة التكرار: نفس الاسم من مصدرين = سطر واحد بالمصدر الأقوى
  const deduped = [];
  for (const cand of candidates) {
    const twin = deduped.find((existing) => sameName(existing.name, cand.name));
    if (!twin) deduped.push(cand);
    else if (pickBestName([twin, cand])?.source === cand.source) {
      deduped[deduped.indexOf(twin)] = cand;
    }
  }
  const best = pickBestName(deduped);

  const tcStatus = truecallerStatus(uid);
  const confidence = confidenceOf({ name: best?.name, source: best?.source, verified: Boolean(tc.ok && tc.found) });
  const level = levelOf(confidence);
  const linked = tcStatus.linked;

  const report = {
    ok: true,
    number: digits,
    pretty,
    e164: parsed.e164,
    country: {
      known: country.known,
      name: country.country,
      iso: country.iso,
      flag: country.flag,
      capital: country.capital || null,
      tz: country.tz || null,
      code: country.code,
      lengthOk: country.lengthOk !== false,
    },
    line: { type: line.type, label: line.label },
    whatsapp: {
      checked: Boolean(sock),
      exists: wa.exists,
      about: wa.about,
      photo: Boolean(wa.photo),
      business: wa.business,
    },
    name: best ? { value: best.name, source: best.source, sourceLabel: sourceLabel(best.source) } : null,
    candidates: deduped.map((c) => ({ name: c.name, source: c.source, sourceLabel: sourceLabel(c.source) })),
    truecaller: {
      linked,
      searched: useTruecaller,
      ok: Boolean(tc.ok),
      found: Boolean(tc.name),
      message: tc.message || null,
      reason: tc.reason || null,
      career: tc.carrier || null,
      spam: tc.spam || null,
      tags: tc.tags || [],
      jobTitle: tc.jobTitle || null,
      address: tc.address || null,
    },
    confidence: { score: confidence, level: level.level, label: level.label },
    hasName: Boolean(best?.name),
    at: Date.now(),
  };
  cacheSet(uid, digits, report);
  return report;
}

function sourceLabel(source) {
  return ({
    contact: "جهات الاتصال",
    contacts: "جهات الاتصال",
    whatsapp: "واتساب",
    saved: "دفتر الأسماء",
    truecaller: "Truecaller",
  })[source] || source;
}

// ── ④ نص جاهز لواتساب ────────────────────────────────────────────────────────
export function formatReportForWhatsApp(report) {
  if (!report?.ok) return `❌ ${report?.message || "تعذّر البحث"}`;
  const yes = (v) => (v === true ? "✅ نعم" : v === false ? "❌ لا" : "— لم يُتحقق");
  const rows = [
    `🔎 *معلومات الرقم* ${report.pretty}`,
    "",
    `━━━━━━━━━━━━━━━`,
    `👤 *الاسم:* ${report.name ? `${report.name.value} — _${report.name.sourceLabel}_` : "لا يوجد اسم في أي مصدر"}`,
    report.confidence.score ? `📊 *الثقة:* ${report.confidence.label} (${report.confidence.score}%)` : null,
    `🌍 *الدولة:* ${report.country.flag} ${report.country.name}${report.country.iso ? ` (${report.country.iso})` : ""} — +${report.country.code || "?"}`,
    report.country.capital ? `🏙️ *العاصمة:* ${report.country.capital} · ⏰ ${report.country.tz}` : null,
    `📱 *نوع الخط:* ${report.line.label}`,
    `💬 *واتساب:* ${yes(report.whatsapp.exists)}`,
    report.whatsapp.about ? `📝 *الوصف:* ${report.whatsapp.about}` : null,
    report.whatsapp.business ? `🏢 *حساب أعمال:* ${report.whatsapp.business.category || report.whatsapp.business.description || "نعم"}` : null,
    "",
    `🔗 *Truecaller:* ${report.truecaller.linked ? (report.truecaller.found ? "وجد الاسم" : "لم يجد اسماً") : "غير مربوط — اربطه من قسم رسائلي"}`,
    report.truecaller.jobTitle ? `💼 ${report.truecaller.jobTitle}` : null,
    report.truecaller.address ? `📍 ${report.truecaller.address}` : null,
    report.truecaller.spam?.score ? `⚠️ *سمعة:* ${report.truecaller.spam.score} (${report.truecaller.spam.type || "غير محدد"})` : null,
    "",
    `🕓 ${new Date(report.at).toLocaleString("ar-EG", { hour12: true })}`,
  ].filter(Boolean);
  return rows.join("\n");
}
