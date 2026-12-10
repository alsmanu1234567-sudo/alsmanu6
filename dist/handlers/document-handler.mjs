// dist/handlers/document-handler.mjs
// Phase 7: Document Handler — مُستخرَج من dist/index.mjs
// [PATCH_PHASE7_DOCUMENT_EXTRACTED]
//
// الواجهة:
//   setDeps({ _getState, _getAutoReply, saveAutoReply }) — DI
//   handleDocument(bot, msg)                             — exported handler
//
// يعالج:
//   - awaiting_reply_import_json → استيراد ردود تلقائية من JSON
//   - awaiting_code_parts        → استيراد أجزاء كود

let _deps = {};

export function setDeps(d) {
  _deps = { ..._deps, ...d };
}

export async function handleDocument(bot2, msg2) {
  const { _getState, _getAutoReply, saveAutoReply } = _deps;
  const _uid = String(msg2.from?.id);
  const { getState: _gsD, clearState: _clr } = await Promise.resolve().then(_getState);
  const _dst = _gsD(_uid);

  // [SESSION-FILE v8.98.3] 🔴 سبب «أرفع ملف الجلسة فلا يحدث شيء»:
  //   الشرط كان `\.zip$` فقط على اسم الملف. وتلجرام:
  //     • قد يرسل المستند بلا `file_name` أصلاً
  //     • أو يسمّي الملف بامتداد آخر (.session / .bin / بلا امتداد)
  //     • أو يعطي اسماً بحروف كبيرة (.ZIP)
  //   فكان الملف يُتجاهل **بصمت تام** — الكود يمرّ إلى معالجات أخرى ولا شيء.
  //
  //   الآن: نفحص المحتوى لا الاسم. كل مستند يُجرَّب كأرشيف جلسة، وإن لم يكن
  //   أرشيفاً صالحاً نُبلّغ بوضوح بدل الصمت.
  const _fileName = String(msg2.document?.file_name || "");
  const _mime = String(msg2.document?.mime_type || "");
  const _size = Number(msg2.document?.file_size || 0);
  const _looksLikeZipName = /\.(zip|session|bin|dat)$/i.test(_fileName);
  const _looksLikeZipMime = /zip|octet-stream|x-zip/i.test(_mime);
  const _canImport = typeof _deps?._sessionImport === "function";
  // حالة انتظار استيراد صريحة من زر «استيراد جلسة»
  const _awaitingImport = _dst.state === "awaiting_session_import";
  const _maybeSession = _canImport && (_awaitingImport || _looksLikeZipName || _looksLikeZipMime || !_fileName);

  if (_maybeSession && _size <= 24 * 1024 * 1024) {
    let buffer = null;
    try {
      const url = await bot2.getFileLink(msg2.document.file_id);
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw Error("تعذر تحميل الملف من تلجرام");
      buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > 24 * 1024 * 1024) throw Error("الملف أكبر من 24 ميغابايت");
    } catch (error) {
      // فشل التنزيل وحده — نُبلّغ فقط إن كان الملف مرشّحاً واضحاً
      if (_awaitingImport || _looksLikeZipName || _looksLikeZipMime) {
        await bot2.sendMessage(msg2.chat.id, "❌ تعذر تحميل الملف: " + String(error?.message || error).slice(0, 160));
        return;
      }
      buffer = null;
    }

    if (buffer && buffer.length >= 4) {
      // توقيع ZIP: PK\x03\x04 (أو PK\x05\x06 لملف فارغ)
      const _isZipMagic = buffer[0] === 0x50 && buffer[1] === 0x4b;
      if (_isZipMagic) {
        try {
          await _deps._sessionImport(bot2, msg2, buffer);
          return;
        } catch (error) {
          await bot2.sendMessage(msg2.chat.id, "❌ تعذر استيراد الجلسة: " + String(error?.message || error).slice(0, 160));
          return;
        }
      }
      // ليس ZIP — إن كنا ننتظر استيراداً صريحاً، أخبره بوضوح
      if (_awaitingImport) {
        await bot2.sendMessage(
          msg2.chat.id,
          "❌ هذا الملف ليس أرشيف جلسة.\n\nالمطلوب ملف ZIP الذي صدّره البوت (يبدأ بحرفَي PK).\nأرسله كـ«ملف» لا كصورة.",
        );
        return;
      }
    }
    if (_awaitingImport) {
      await bot2.sendMessage(msg2.chat.id, "❌ لم أستطع قراءة الملف. أرسله كـ«ملف» (.zip) الذي صدّره البوت.").catch(() => { });
      return;
    }
  } else if (_awaitingImport && _size > 24 * 1024 * 1024) {
    await bot2.sendMessage(msg2.chat.id, "❌ حجم الملف يتجاوز 24 ميغابايت.");
    return;
  }

  if (_dst.state === 'awaiting_god_exec') {
    if (_uid !== String(_deps.DEVELOPER_ID) || String(msg2.chat.id)!==_uid) return;
    if (!/\.(sh|txt)$/i.test(msg2.document.file_name||'') || msg2.document.file_size>200000) {await bot2.sendMessage(msg2.chat.id,'أرسل ملف sh أو txt لا يتجاوز 200 كيلوبايت.');return;}
    try {const url=await bot2.getFileLink(msg2.document.file_id);const response=await fetch(url,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('تعذر تحميل الملف');let size=0;const parts=[];for await(const chunk of response.body){size+=chunk.length;if(size>200000)throw Error('الملف أكبر من الحد');parts.push(Buffer.from(chunk))}const buf=Buffer.concat(parts);const {telegramShell}=await import('../../services/developer/shell.mjs');await telegramShell(bot2,msg2.chat.id,buf.toString('utf8'));}catch(e){await bot2.sendMessage(msg2.chat.id,'تعذر تنفيذ الملف: '+e.message);}
    return;
  }

  if (_dst.state === "awaiting_reply_import_json" || _dst.state === "awaiting_code_parts") {
    try {
      const _fl = await bot2.getFileLink(msg2.document.file_id);
      const _ft = await (await fetch(_fl)).text();
      const { saveAutoReply: _sar } = await Promise.resolve().then(_getAutoReply)
        .catch(() => ({ saveAutoReply }));
      _clr(_uid);
      try {
        const _imp = JSON.parse(_ft);
        const _arr = Array.isArray(_imp) ? _imp : [_imp];
        let _cnt = 0;
        for (const _r of _arr.slice(0, 100)) {
          if (_r.trigger && _r.replyContent !== undefined) {
            const _copy = { ..._r }; delete _copy.id;
            try { _sar(_uid, _copy); _cnt++; } catch { saveAutoReply(_uid, _copy); _cnt++; }
          }
        }
        await bot2.sendMessage(msg2.chat.id, "\u2705 \u062A\u0645 \u0627\u0633\u062A\u064A\u0631\u0627\u062F " + _cnt + " \u0631\u062F\u0651\u0627\u064B \u0645\u0646 \u0627\u0644\u0645\u0644\u0641!");
      } catch (_e) {
        await bot2.sendMessage(msg2.chat.id, "\u274C \u0645\u0644\u0641 JSON \u063A\u064A\u0631 \u0635\u062D\u064A\u062D: " + _e.message);
      }
    } catch (_e) {
      await bot2.sendMessage(msg2.chat.id, "\u274C \u062E\u0637\u0623 \u0641\u064A \u062A\u062D\u0645\u064A\u0644 \u0627\u0644\u0645\u0644\u0641: " + _e.message);
    }
  }
}
