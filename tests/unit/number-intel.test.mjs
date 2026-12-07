// tests/unit/number-intel.test.mjs — [NUMBER-INFO v8.67.0]
// تطبيع الأرقام، الدولة، نوع الخط، وترتيب مصادر الاسم — كلها بلا شبكة.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePhone,
  normalizeDigits,
  detectCountry,
  detectLineType,
  formatPretty,
  pickBestName,
  sameName,
  confidenceOf,
  levelOf,
  cacheSet,
  cacheGet,
  _resetNumberIntelCacheForTest,
} from "../../dist/lib/number-intel.mjs";

test("تطبيع: الصيغ الدولية والمحلية والأرقام العربية", () => {
  assert.equal(normalizePhone("+249114375739").digits, "249114375739");
  assert.equal(normalizePhone("00249912345678").digits, "249912345678");
  assert.equal(normalizePhone("0114375739").digits, "249114375739"); // صفر محلي ⇒ رمز الدولة
  assert.equal(normalizePhone("٠٩١٢٣٤٥٦٧٨").digits, "249912345678"); // أرقام عربية
  assert.equal(normalizePhone("0912-345-678").digits, "249912345678");
  assert.equal(normalizePhone("(0912) 345 678").digits, "249912345678");
  assert.equal(normalizePhone("\u200f+249912345678\u200e").digits, "249912345678"); // علامات اتجاه
  assert.equal(normalizeDigits("١٢٣٤٥٦٧٨٩٠"), "1234567890");
});

test("تطبيع: يرفض الفارغ والحروف والقصير والطويل", () => {
  assert.equal(normalizePhone("").reason, "empty");
  assert.equal(normalizePhone("abc123").reason, "not-digits");
  assert.equal(normalizePhone("12345").reason, "too-short");
  assert.equal(normalizePhone("1234567890123456").reason, "too-long");
  assert.equal(normalizePhone("5551234", { defaultCountry: "" }).reason, "no-country-code"); // بلا رمز دولة معروف
});

test("تمييز الدولة: السودان ومصر والسعودية والإمارات", () => {
  const sd = detectCountry("249114375739");
  assert.equal(sd.code, "249");
  assert.equal(sd.iso, "SD");
  assert.equal(sd.flag, "🇸🇩");
  assert.equal(sd.capital, "الخرطوم");
  assert.equal(detectCountry("201001234567").iso, "EG");
  assert.equal(detectCountry("966501234567").iso, "SA");
  assert.equal(detectCountry("971501234567").iso, "AE");
  assert.equal(detectCountry("999999999999").known, false);
});

test("الرمز الأطول يفوز: 1 و 7 لا يخطفان أرقاماً أطول", () => {
  assert.equal(detectCountry("14155552671").code, "1");
  assert.equal(detectCountry("79161234567").code, "7");
  assert.equal(detectCountry("249912345678").code, "249"); // وليس 2 أو 24
});

test("نوع الخط: جوال/أرضي/غير مؤكد", () => {
  assert.equal(detectLineType("249912345678").type, "mobile");
  assert.equal(detectLineType("249114375739").type, "unknown"); // 11 ليست بادئة جوال معروفة — لا ندّعي
  assert.equal(detectLineType("249183000000").type, "unknown");
  assert.equal(detectLineType("112").type, "special");
});

test("تنسيق العرض", () => {
  assert.equal(formatPretty("249114375739"), "+249 11 437 5739");
  assert.equal(formatPretty("999999999999"), "+999999999999");
});

test("ترتيب المصادر: جهات الاتصال ثم واتساب ثم تروكولر", () => {
  assert.equal(pickBestName([{ name: "اسم تروكولر", source: "truecaller" }, { name: "اسم واتساب", source: "whatsapp" }]).source, "whatsapp");
  assert.equal(pickBestName([{ name: "محمد علي", source: "contact" }, { name: "محمد علي", source: "whatsapp" }]).source, "contact");
  assert.equal(pickBestName([{ name: "أ", source: "whatsapp" }]), null); // حرف واحد ليس اسماً
  assert.equal(pickBestName([]), null);
  assert.equal(pickBestName(null), null);
});

test("مقارنة الأسماء تتجاوز التشكيل والهمزات والتاء المربوطة", () => {
  assert.equal(sameName("أَحْمَد", "احمد"), true);
  assert.equal(sameName("مصطفى", "مصطفي"), true);
  assert.equal(sameName("فاطمة", "فاطمه"), true);
  assert.equal(sameName("محمد", "أحمد"), false);
  assert.equal(sameName("", ""), false);
});

test("الثقة والمستوى", () => {
  const high = confidenceOf({ name: "محمد علي", source: "contacts", verified: true });
  assert.ok(high >= 80);
  assert.equal(levelOf(high).level, "high");
  assert.equal(levelOf(confidenceOf({ name: "سارة", source: "whatsapp" })).level, "medium");
  assert.equal(levelOf(0).level, "none");
});

test("الذاكرة المؤقتة تعيد نفس التقرير ثم تنتهي", () => {
  _resetNumberIntelCacheForTest();
  const uid = `cache-${Date.now()}`;
  assert.equal(cacheGet(uid, "249912345678"), null);
  cacheSet(uid, "249912345678", { ok: true, number: "249912345678" });
  assert.equal(cacheGet(uid, "+249912345678").number, "249912345678"); // نفس الرقم بصيغة أخرى
  assert.equal(cacheGet("other-user", "249912345678"), null); // معزول لكل مستخدم
  _resetNumberIntelCacheForTest();
  assert.equal(cacheGet(uid, "249912345678"), null);
});
