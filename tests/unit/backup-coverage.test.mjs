// tests/unit/backup-coverage.test.mjs — [v8.87.0]
// النسخة الاحتياطية كانت تُغطّي 8 أقسام وتترك بيانات يستعيدها المطوّر فعلاً:
// الرسائل المجدولة · الأسعار · جهات الاتصال · المنشورات التلقائية · الصور
// · البحث · كلمات الحماية · قوائم المجموعات.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSnapshot, restoreSnapshot, validateSnapshot, filterAreas, ALL_AREAS, AREAS,
} from "../../services/developer/settings-backup.mjs";
import { EXTRA_AREAS, buildExtraRow, countExtraRow, FULL_AREAS } from "../../services/developer/backup-areas.mjs";
import { MAX_GITHUB_BYTES } from "../../services/developer/github-backup.mjs";

const HEAVY = {
  replies: [{ trigger: "hi", reply: "أهلاً" }],
  autopost: [{ text: "منشور يومي", everyMinutes: 120, enabled: true, groupId: "g1@g.us" }],
  dynamicPrices: { pro: 5000, promax: 9000 },
  scheduledMessages: [{ text: "تذكير", at: "2026-01-01T10:00", to: "966500000000" }],
  customContactLists: { vip: [{ number: "966500000000", label: "أحمد" }] },
  wordGuard: true, wordPresets: ["سيء"],
  imageSettings: { quality: 90 },
};

test("① التغطية 16 قسماً لا 8", () => {
  assert.equal(ALL_AREAS.length, 16, "عدد الأقسام");
  for (const k of Object.keys(EXTRA_AREAS)) assert.ok(ALL_AREAS.includes(k), `القسم ${k} مفقود`);
  assert.equal(Object.keys(FULL_AREAS).length, 16);
});

test("② كل قسم جديد له اسم عربي", () => {
  for (const k of Object.keys(EXTRA_AREAS)) {
    assert.ok(AREAS[k] && AREAS[k].length > 2, `القسم ${k} بلا اسم`);
  }
});

test("③ الرفع يجمع الأقسام الجديدة", () => {
  const snap = buildSnapshot({
    userIds: ["u1"], areas: ALL_AREAS,
    getUser: () => HEAVY, getReplies: () => HEAVY.replies,
  });
  const row = snap.users.u1;
  for (const k of ["scheduled", "prices", "contacts", "autopost", "profanity", "imageTools"]) {
    assert.ok(row[k], `القسم ${k} لم يُجمع`);
  }
});

test("④ filterAreas لا يُسقط الأقسام الجديدة (كان يُفرّغها)", () => {
  const snap = buildSnapshot({ userIds: ["u1"], areas: ALL_AREAS, getUser: () => HEAVY });
  const scoped = filterAreas(snap, ALL_AREAS);
  assert.deepEqual(Object.keys(scoped.users.u1).sort(), Object.keys(snap.users.u1).sort(),
    "التصفية يجب ألا تُفقد شيئاً حين تختار الكل");
});

test("⑤ التنزيل والاستعادة على مستخدم جديد: كل شيء يصل", () => {
  const snap = buildSnapshot({ userIds: ["u1"], areas: ALL_AREAS, getUser: () => HEAVY });
  const dst = {};
  const rep = restoreSnapshot(snap, {
    userIds: ["u1"], getUser: () => null, onlyExistingUsers: false,
    saveUser: (id, p) => { dst[id] = { ...(dst[id] || {}), ...p }; }, setReplies: () => {},
  });
  assert.equal(rep.errors.length, 0, rep.errors.join("·"));
  const r = dst.u1 || {};
  assert.ok(Array.isArray(r.autopost) && r.autopost.length === 1, "المنشورات");
  assert.equal(r.dynamicPrices?.pro, 5000, "الأسعار");
  assert.ok(Array.isArray(r.scheduledMessages), "المجدولة");
  assert.ok(r.customContactLists?.vip, "جهات الاتصال");
  assert.equal(r.wordGuard, true, "كلمات الحماية");
  assert.equal(r.imageSettings?.quality, 90, "أدوات الصور");
});

test("⑥ لا رقم هاتف ولا معرّف مجموعة يُرفع أو يُستعاد", () => {
  const snap = buildSnapshot({ userIds: ["u1"], areas: ALL_AREAS, getUser: () => HEAVY });
  const raw = JSON.stringify(snap);
  assert.doesNotMatch(raw, /966500000000/, "رقم الهاتف");
  assert.doesNotMatch(raw, /g1@g\.us/, "معرّف المجموعة");
  const dst = {};
  restoreSnapshot(snap, {
    userIds: ["u1"], getUser: () => null, onlyExistingUsers: false,
    saveUser: (id, p) => { dst[id] = p; }, setReplies: () => {},
  });
  assert.doesNotMatch(JSON.stringify(dst), /966500000000/, "تسرّب عند الاستعادة");
});

test("⑦ لا مفاتيح سرّية", () => {
  const snap = buildSnapshot({
    userIds: ["u1"], areas: ALL_AREAS,
    getUser: () => ({ ...HEAVY, apiKey: "secret", telegramChatId: "123", token: "abc", sessionId: "s" }),
  });
  const raw = JSON.stringify(snap);
  for (const bad of ["secret", "telegramChatId", "abc", "sessionId"]) {
    assert.doesNotMatch(raw, new RegExp(bad), `تسرّب ${bad}`);
  }
});

test("⑧ الدمج لا يستبدل القيم الموجودة", () => {
  const snap = buildSnapshot({ userIds: ["u1"], areas: ALL_AREAS, getUser: () => HEAVY });
  const dst = { u1: { dynamicPrices: { pro: 100 } } };
  restoreSnapshot(snap, {
    userIds: ["u1"], getUser: (id) => dst[id] || {},
    saveUser: (id, p) => { dst[id] = { ...dst[id], ...p }; }, setReplies: () => {},
    mode: "merge",
  });
  assert.equal(dst.u1.dynamicPrices.pro, 100, "القيمة القديمة محفوظة");
});

test("⑨ الحجم يدخل GitHub حتى مع 10 مستخدمين ثقيلين", () => {
  const users = {};
  for (let i = 0; i < 10; i++) {
    users["u" + i] = {
      ...HEAVY,
      replies: Array.from({ length: 200 }, (_, j) => ({ trigger: "كلمة" + j, reply: "رد " + j })),
      scheduledMessages: Array.from({ length: 100 }, (_, j) => ({ text: "رسالة " + j, at: "2026-01-01" })),
      autopost: Array.from({ length: 50 }, (_, j) => ({ text: "منشور " + j, everyMinutes: 60 })),
    };
  }
  const snap = buildSnapshot({
    userIds: Object.keys(users), areas: ALL_AREAS,
    getUser: (id) => users[id], getReplies: (id) => users[id].replies,
  });
  const bytes = Buffer.byteLength(JSON.stringify(snap));
  assert.ok(bytes <= MAX_GITHUB_BYTES, `${(bytes / 1024).toFixed(0)}KB يتجاوز السقف`);
  assert.equal(validateSnapshot(snap).ok, true);
});

test("⑩ كل الأقسام الجديدة تُصفّى بلا فقدان", () => {
  const snap = buildSnapshot({ userIds: ["u1"], areas: ALL_AREAS, getUser: () => HEAVY });
  for (const area of Object.keys(EXTRA_AREAS)) {
    const scoped = filterAreas(snap, [area]);
    const keys = Object.keys(scoped.users.u1 || {});
    assert.ok(keys.length === 0 || keys.includes(area), `القسم ${area} ضاع في التصفية`);
  }
});
