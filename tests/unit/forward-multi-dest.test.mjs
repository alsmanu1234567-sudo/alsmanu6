// tests/unit/forward-multi-dest.test.mjs — [v8.85.0]
// عدد حرّ من المصادر والوجهات، بلا شرط ملكية.
import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeTarget, normalizeTargetList, buildDestinations,
  destinationsOf, sourcesOf, findSelfLoop, checkTargetLimits, TARGET_LIMITS,
} from "../../services/forward-targets.mjs";

test("① يقبل أرقاماً خامّة ويحوّلها لjid", () => {
  assert.equal(normalizeTarget("966512345678"), "966512345678@s.whatsapp.net");
  assert.equal(normalizeTarget("+249 900 000 001"), "249900000001@s.whatsapp.net");
});

test("② يقبل jid كامل بأي نوع", () => {
  for (const j of ["120363@g.us", "123@newsletter", "9665@s.whatsapp.net", "abc123@lid"]) {
    assert.equal(normalizeTarget(j), j);
  }
});

test("③ يقبل روابط القنوات والمجموعات (تُحلّ على السوكت)", () => {
  assert.match(normalizeTarget("https://whatsapp.com/channel/AbCdEf"), /whatsapp\.com\/channel/);
  assert.match(normalizeTarget("https://chat.whatsapp.com/XYZ"), /chat\.whatsapp\.com/);
});

test("④ يرفض غير الصالح", () => {
  for (const bad of ["", "   ", "!!!", "ab", null, undefined]) {
    assert.equal(normalizeTarget(bad), null, `يجب رفض: ${JSON.stringify(bad)}`);
  }
});

test("⑤ يوحّد ويحذف المكرر", () => {
  const out = normalizeTargetList(["966512345678", "966512345678@s.whatsapp.net", "a@g.us", "", null]);
  assert.deepEqual(out, ["966512345678@s.whatsapp.net", "a@g.us"]);
});

test("⑥ وجهات متعددة من أشكال مختلفة", () => {
  assert.deepEqual(buildDestinations({ destinations: ["a@g.us", "b@newsletter"] }), ["a@g.us", "b@newsletter"]);
  assert.deepEqual(buildDestinations({ destination: "a@g.us" }), ["a@g.us"]);
  assert.deepEqual(buildDestinations({ destination: "a@g.us,b@newsletter" }), ["a@g.us", "b@newsletter"]);
  assert.deepEqual(buildDestinations({ destination: "a@g.us، b@newsletter" }), ["a@g.us", "b@newsletter"]);
});

test("⑦ القاعدة القديمة (destination واحد) تعمل كما هي", () => {
  assert.deepEqual(destinationsOf({ destination: "old@g.us" }), ["old@g.us"]);
  assert.deepEqual(destinationsOf({}), []);
});

test("⑧ القاعدة الجديدة (destinations متعددة)", () => {
  assert.deepEqual(destinationsOf({ destinations: ["a@g.us", "b@g.us"] }), ["a@g.us", "b@g.us"]);
  assert.deepEqual(destinationsOf({ destinations: ["a@g.us"], destination: "b@g.us" }), ["a@g.us"], "الجديد يفوز");
});

test("⑨ مصدر = وجهة ⇒ حلقة تُرفض", () => {
  assert.deepEqual(findSelfLoop(["a@g.us", "b@g.us"], ["b@g.us"]), ["b@g.us"]);
  assert.deepEqual(findSelfLoop(["a@g.us"], ["b@g.us"]), []);
});

test("⑩ سقف واسع: 200 مصدر · 50 وجهة", () => {
  assert.equal(TARGET_LIMITS.maxSources, 200);
  assert.equal(TARGET_LIMITS.maxDestinations, 50);
  const many = Array.from({ length: 51 }, (_, i) => `g${i}@g.us`);
  assert.match(checkTargetLimits([], many), /الحد 50 وجهة/);
  assert.equal(checkTargetLimits([], many.slice(0, 50)), null);
});

test("⑪ عدد حرّ واقعي: 15 مصدراً و10 وجهات", () => {
  const src = Array.from({ length: 15 }, (_, i) => `s${i}@g.us`);
  const dst = Array.from({ length: 10 }, (_, i) => `d${i}@newsletter`);
  assert.equal(checkTargetLimits(src, dst), null, "لا قيد على هذا العدد");
  assert.deepEqual(findSelfLoop(src, dst), []);
});

test("⑫ المصادر الفعلية تُقرأ بأمان", () => {
  assert.deepEqual(sourcesOf({ sources: ["a@g.us"] }), ["a@g.us"]);
  assert.deepEqual(sourcesOf({}), []);
  assert.deepEqual(sourcesOf({ sources: null }), []);
});
