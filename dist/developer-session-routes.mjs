// dist/developer-session-routes.mjs
// [v8.97.8] 📦 مسارات خزنة الجلسات في لوحة المطور
//
// التصميم الآمن (عكس الميزة القديمة):
//   ① نسخ  → يبني ZIP، يتحقق منه 3 مرات، يحفظه على القرص، يعيده للتDownload.
//   ② استرداد → يفكّ إلى مجلد **مؤقت**، يتحقق بايت ببايت، ثم:
//        • ينقل الجلسة الحالية إلى `quarantine/` (لا يحذفها)
//        • ينقل المجلد المؤقت لمكانه
//        • يعيد الاتصال
//        • إن فشل أي شيء: يرجع القديمة فوراً.
//   ③ بيانات المستخدم (`data/`) و`backups/` لا تُلمس — مسارات مختلفة.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import * as Vault from "../services/developer/session-vault.mjs";

const MAX_UPLOAD = 96 * 1024 * 1024;

function safeName(name) {
  return String(name || "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
}

export function createSessionRoutes({
  sessionsRoot,
  backupsRoot,
  getUserSessions,          // (uid) => [{ key, dir, phone }]
  reconnect,                // async (uid, phone) => void
  quarantineSession,        // async (uid, sessionKey) => void  (اختياري)
  // [v8.98.5] 📤 الإرسال إلى تلجرام — «أعمل تصدير فيصدرها ويبعتها للمستخدم في تلجرام»
  // بدون هذه الدالة يعيد المسار base64 للمتصفح فقط، ولا يصل شيء لتلجرام إطلاقاً.
  sendToTelegram,           // async (chatId, zipBuffer, filename) => { ok, error }
  clock = Date.now,
} = {}) {
  const backupsDir = join(backupsRoot, "sessions");

  /** يحدد مجلد الجلسة للرقم أو للمستخدم */
  async function pickSession(uid, phone) {
    // بلا uid ⇒ كل الجلسات (وضع المطوّر الذي يرى السيرفر كله)
    const list = await getUserSessions(uid);
    if (!list.length) throw new Error("لا توجد جلسات محفوظة — اربط رقماً أولاً");
    if (!phone) {
      // اختر الجلسة السليمة الأكبر حجماً — لا أول مجلد أبجدياً قد يكون ميتاً
      const ranked = [...list].sort((a, b) => {
        const ha = Vault.inspectSession(a.dir).bytes || 0;
        const hb = Vault.inspectSession(b.dir).bytes || 0;
        return hb - ha;
      });
      return ranked[0];
    }
    const digits = String(phone).replace(/\D/g, "");
    const found = list.find((s) => String(s.phone || "").replace(/\D/g, "") === digits);
    if (!found) throw new Error(`لا توجد جلسة للرقم ${digits}`);
    return found;
  }

  function register(app, { auth, guarded, json }) {
    // ─── ① نظرة عامة على الجلسات والنسخ ───────────────────────────
    app.get("/api/developer/sessions", auth, guarded(async (req) => {
      const uid = String(req.query?.uid || "");
      const sessions = await getUserSessions(uid);
      const withHealth = sessions.map((s) => {
        const insp = Vault.inspectSession(s.dir);
        return {
          key: s.key,
          phone: s.phone || insp.phone,
          dir: s.dir,
          files: insp.files,
          bytes: insp.bytes,
          healthy: insp.ok,
          counts: insp.counts,
          problems: insp.problems,
          warnings: insp.warnings,
          me: insp.me,
        };
      });
      return {
        ok: true,
        sessionsRoot,
        backupsDir,
        sessions: withHealth,
        backups: Vault.listBackupsOnDisk(backupsRoot),
      };
    }));

    // ─── ② نسخة احتياطية كاملة ────────────────────────────────────
    // ترجع JSON عادي مع البيانات base64 (fetch في الواجهة يفكّها) — لا Streaming
    // حتى يعمل خلف أي نفق.
    app.post("/api/developer/sessions/backup", auth, guarded(async (req) => {
      const uid = String(req.body?.uid || "");
      const phone = String(req.body?.phone || "");
      const label = String(req.body?.label || "");
      const keepOnDisk = req.body?.keepOnDisk !== false;
      const target = await pickSession(uid, phone);

      const built = Vault.buildBackup(target.dir, { label });
      if (!built.ok) throw new Error(built.error || "تعذّر بناء النسخة");

      let onDisk = null;
      if (keepOnDisk) {
        onDisk = Vault.saveBackupToDisk(backupsRoot, built.zip, { sessionKey: target.key, phone: built.inspect.phone });
      }

      // ── [v8.98.5] 📤 أرسل الملف إلى تلجرام فوراً ──────────────────────────
      // الطلب: «في الويب آب في قسم الربط عاوز لم اعمل تصدير يصدرها ويبعتها
      // للمستخدم في تلجرام». قبل هذا السطر كان الملف يبقى base64 في المتصفح
      // ولا يصل تلجرام أبداً — عطل صامت آخر.
      const filename = `wa-${built.inspect.phone || "session"}-${safeName(new Date(clock()).toISOString().slice(0, 19))}.zip`;
      let telegram = { attempted: false, ok: false, error: null };
      if (req.body?.sendToTelegram !== false) {
        const chatId = String(req.body?.chatId || uid || "");
        if (!chatId) {
          telegram = { attempted: true, ok: false, error: "لا معرّف تلجرام (chatId/uid) — لم يُرسل الملف" };
        } else if (typeof sendToTelegram !== "function") {
          telegram = { attempted: true, ok: false, error: "قناة تلجرام غير موصولة في هذا الإصدار" };
        } else {
          telegram = { attempted: true, ...(await sendToTelegram(chatId, built.zip, filename)) };
        }
      }

      return {
        ok: true,
        phone: built.inspect.phone,
        sessionKey: target.key,
        fileCount: built.manifest.fileCount,
        bytes: built.zip.length,
        digest: Vault.sha256(built.zip).slice(0, 16),
        manifest: built.manifest,
        inspect: {
          ok: built.inspect.ok,
          counts: built.inspect.counts,
          problems: built.inspect.problems,
        },
        savedOnDisk: onDisk ? { file: onDisk.file.split("/").pop(), dir: onDisk.dir, valid: onDisk.ok, problems: onDisk.problems } : null,
        // [v8.98.5] نتيجة الإرسال إلى تلجرام — لا صمت: نجاح أو سبب صريح
        telegram,
        telegramNotice: telegram.attempted
          ? (telegram.ok ? `✅ أُرسل الملف إلى تلجرام (${filename})` : `⚠️ لم يُرسل إلى تلجرام: ${telegram.error}`)
          : "تم تخطّي الإرسال إلى تلجرام بناءً على الطلب.",
        // البيانات للتنزيل في المتصفح
        filename,
        dataBase64: built.zip.toString("base64"),
        /** نسخه يدوياً إلى مجلد `bin/libraries` أو أي مكان خارج البوت */
        copyHint: `cp '${onDisk?.file || ""}' <مجلد-خارجي>/`,
      };
    }));

    // ─── ③ التحقق من نسخة (بدون كتابة) ────────────────────────────
    app.post("/api/developer/sessions/verify", auth, guarded(async (req) => {
      const fromDisk = String(req.body?.file || "");
      let buf;
      if (fromDisk) {
        const safe = safeName(fromDisk);
        const full = join(backupsDir, safe);
        if (!existsSync(full)) throw new Error("الملف غير موجود في مجلد النسخ");
        buf = readFileSync(full);
      } else if (req.body?.dataBase64) {
        buf = Buffer.from(String(req.body.dataBase64), "base64");
      } else {
        throw new Error("أرسل dataBase64 أو file");
      }
      const v = Vault.verifyBackup(buf);
      return {
        ok: v.ok,
        problems: v.problems,
        bytes: buf.length,
        manifest: v.manifest ? {
          createdAt: v.manifest.createdAt,
          phone: v.manifest.phone,
          label: v.manifest.label,
          fileCount: v.manifest.fileCount,
          totalBytes: v.manifest.totalBytes,
        } : null,
        files: v.files,
      };
    }));

    // ─── ④ قائمة النسخ على القرص ──────────────────────────────────
    app.get("/api/developer/sessions/backups", auth, guarded(async () => ({
      ok: true,
      dir: backupsDir,
      backups: Vault.listBackupsOnDisk(backupsRoot),
    })));

    // ─── ⑤ استرداد (المسار الآمن) ─────────────────────────────────
    app.post("/api/developer/sessions/restore", auth, guarded(async (req) => {
      const uid = String(req.body?.uid || "");
      const fromDisk = String(req.body?.file || "");
      const dataBase64 = String(req.body?.dataBase64 || "");
      let buf;
      if (fromDisk) {
        const full = join(backupsDir, safeName(fromDisk));
        if (!existsSync(full)) throw new Error("ملف النسخة غير موجود");
        buf = readFileSync(full);
      } else if (dataBase64) {
        if (dataBase64.length * 0.75 > MAX_UPLOAD) throw new Error("الملف أكبر من الحد المسموح");
        buf = Buffer.from(dataBase64, "base64");
      } else {
        throw new Error("اختر نسخة محفوظة أو ارفع ملفاً");
      }

      // ① تحقق قبل أي تعديل
      const pre = Vault.verifyBackup(buf);
      if (!pre.ok) {
        return { ok: false, stage: "verify", problems: pre.problems, message: "النسخة تالفة — لم يُلمس أي شيء" };
      }
      const phone = String(pre.manifest?.phone || "").replace(/\D/g, "");
      if (!phone || phone.length < 8) {
        return { ok: false, stage: "verify", problems: ["لا رقم صالح في البيان"], message: "أُلغيت العملية — لا يُعرف الرقم" };
      }

      // ② استخدم **مفتاح الجلسة القائمة** إن وُجد — وإلا أُنشئ مجلد جديد بلاحقة
      // زائدة (`_249…`) لا يجدها البوت عند إعادة الاتصال.
      let sessionKey = `${uid}_${phone}`;
      try {
        const target0 = await pickSession(uid, phone);
        if (target0?.key) sessionKey = target0.key;
      } catch { /* لا توجد جلسة قائمة لهذا الرقم — نُنشئ واحدة */ }
      if (uid && sessionKey === `${uid}_${phone}`) sessionKey = `${uid}_${phone}`;
      const finalDir = join(sessionsRoot, sessionKey);
      const stagingDir = join(sessionsRoot, `.staging-${sessionKey}-${Date.now()}`);
      const staged = Vault.restoreToStaging(buf, stagingDir);
      if (!staged.ok) {
        try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
        return { ok: false, stage: "staging", problems: staged.problems, message: "فشل التحقق بعد الكتابة — لم يُلمس أي شيء" };
      }

      // ③ نقل الجلسة الحالية إلى الحجر (لا حذف)
      const quarantineDir = join(backupsRoot, "quarantine");
      mkdirSync(quarantineDir, { recursive: true, mode: 0o700 });
      let quarantined = null;
      if (existsSync(finalDir)) {
        const stamp = new Date(clock()).toISOString().replace(/[:.]/g, "-");
        const dest = join(quarantineDir, `${sessionKey}-${stamp}`);
        try {
          renameSync(finalDir, dest);
          quarantined = dest;
        } catch (e) {
          try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
          return { ok: false, stage: "quarantine", message: `تعذّر نقل الجلسة الحالية: ${e?.message || e}` };
        }
      }

      // ④ تثبيت المجلد المؤقت
      try {
        renameSync(stagingDir, finalDir);
      } catch (e) {
        // فشل التثبيت ⇒ أعِد القديمة فوراً
        if (quarantined) {
          try { renameSync(quarantined, finalDir); } catch { }
        }
        try { rmSync(stagingDir, { recursive: true, force: true }); } catch { }
        return { ok: false, stage: "install", message: `تعذّر التثبيت — أُعيدت الجلسة السابقة: ${e?.message || e}` };
      }

      // ⑤ تحقق نهائي داخل المكان النهائي
      const finalCheck = Vault.inspectSession(finalDir);
      if (!finalCheck.ok) {
        // رجوع كامل
        try { rmSync(finalDir, { recursive: true, force: true }); } catch { }
        if (quarantined) { try { renameSync(quarantined, finalDir); } catch { } }
        return { ok: false, stage: "final", problems: finalCheck.problems, message: "الجلسة المستردة غير مكتملة — أُعيدت السابقة" };
      }

      // ⑥ إعادة الاتصال
      let reconnected = false;
      let reconnectError = null;
      try { await reconnect(uid, phone); reconnected = true; }
      catch (e) { reconnectError = String(e?.message || e).slice(0, 200); }

      return {
        ok: true,
        stage: "done",
        phone,
        sessionKey,
        written: staged.written,
        quarantined,
        restoredTo: finalDir,
        inspect: { files: finalCheck.files, counts: finalCheck.counts, problems: finalCheck.problems },
        reconnected,
        reconnectError,
        message: reconnected
          ? `✅ استُعيدت جلسة ${phone} — ${staged.written} ملفاً · الجلسة السابقة محفوظة في الحجر`
          : `⚠️ استُعيدت الجلسة (${staged.written} ملفاً) لكن الاتصال لم يبدأ: ${reconnectError}`,
      };
    }));

    // ─── ⑥ إعادة الجلسة المشطوبة من الحجر ─────────────────────────
    app.get("/api/developer/sessions/quarantine", auth, guarded(async () => {
      const dir = join(backupsRoot, "quarantine");
      let names = [];
      try { names = readdirSync(dir); } catch { }
      return {
        ok: true,
        dir,
        items: names.map((n) => {
          const full = join(dir, n);
          let st = null;
          try { st = statSync(full); } catch { }
          const insp = Vault.inspectSession(full);
          return { name: n, dir: full, mtime: st?.mtimeMs || 0, healthy: insp.ok, phone: insp.phone, files: insp.files };
        }).sort((a, b) => b.mtime - a.mtime),
      };
    }));

    app.post("/api/developer/sessions/quarantine/restore", auth, guarded(async (req) => {
      const uid = String(req.body?.uid || "");
      const name = safeName(req.body?.name || "");
      const src = join(backupsRoot, "quarantine", name);
      if (!existsSync(src)) throw new Error("العنصر غير موجود في الحجر");
      const insp = Vault.inspectSession(src);
      if (!insp.ok || !insp.phone) throw new Error(`الجلسة في الحجر غير مكتملة: ${insp.problems[0] || "غير معروفة"}`);
      const finalDir = join(sessionsRoot, `${uid}_${insp.phone}`);
      if (existsSync(finalDir)) {
        const stamp = new Date(clock()).toISOString().replace(/[:.]/g, "-");
        renameSync(finalDir, join(backupsRoot, "quarantine", `${uid}_${insp.phone}-${stamp}`));
      }
      renameSync(src, finalDir);
      let reconnected = false;
      try { await reconnect(uid, insp.phone); reconnected = true; } catch { }
      return { ok: true, phone: insp.phone, restoredTo: finalDir, reconnected };
    }));
  }

  return { register, backupsDir };
}
