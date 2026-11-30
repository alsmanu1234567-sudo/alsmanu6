import { randomUUID } from "node:crypto";
import {
  COMMAND_CONTROL_FEATURES,
  getMyMsgsSettingsForNumber,
  saveMyMsgsSettingsForNumber,
  normalizeMyMsgsCommandCode,
} from "./my-msgs.mjs";
import { sortGroups } from "./lib/group-sort.mjs";
import { listPins } from "./lib/group-pins.mjs";

/** Web service for the text/settings portion of My Messages. */
export function createMyMsgsWebService({ getUser, inMemoryDB, metaAiImage } = {}) {
  const user = (uid) => getUser(String(uid));

  function settings(uid, phone) {
    const owner = user(uid);
    if (!Array.isArray(owner?.whatsappNumbers) || !owner.whatsappNumbers.some((item) => item.number === phone)) {
      throw Error("الرقم غير مرتبط بحسابك");
    }
    return getMyMsgsSettingsForNumber(owner, phone);
  }

  function save(uid, phone, patch) {
    const result = saveMyMsgsSettingsForNumber(String(uid), phone, patch);
    if (!result) throw Error("تعذر حفظ إعدادات الرقم");
    return result;
  }

  function overview(uid, phone) {
    const owner = user(uid) || {};
    const numbers = (owner.whatsappNumbers || []).map((item) => ({ number: item.number }));
    if (!phone) return { numbers };
    const current = settings(uid, phone);
    return {
      numbers,
      phone,
      features: COMMAND_CONTROL_FEATURES.map((feature) => ({
        id: feature.id,
        name: feature.name,
        help: feature.help,
        enabled: current[feature.enabledKey] ?? feature.defaultEnabled,
        command: current[feature.commandKey] || feature.defaultCommand,
      })),
      customCodes: Array.isArray(current.customCodes) ? current.customCodes : [],
      linkVideoGroupJid: current.linkVideoGroupJid || "",
    };
  }

  function feature(uid, phone, id, input = {}) {
    const current = settings(uid, phone);
    const featureConfig = COMMAND_CONTROL_FEATURES.find((item) => item.id === id);
    if (!featureConfig) throw Error("ميزة غير معروفة");
    if (typeof input.enabled !== "boolean") throw Error("حالة الميزة غير صحيحة");
    const command = normalizeMyMsgsCommandCode(input.command);
    const conflict = COMMAND_CONTROL_FEATURES.find((item) => item.id !== id
      && String(current[item.commandKey] || item.defaultCommand).toLocaleLowerCase() === command.toLocaleLowerCase());
    if (conflict) throw Error("الكود مستخدم لميزة " + conflict.name);
    save(uid, phone, { [featureConfig.enabledKey]: input.enabled, [featureConfig.commandKey]: command });
    return { ok: true };
  }

  function custom(uid, phone, input = {}) {
    const current = settings(uid, phone);
    const codes = Array.isArray(current.customCodes) ? current.customCodes : [];
    const id = input.id;
    if (id && !codes.some((item) => item.id === id)) throw Error("الكود غير موجود");
    const trigger = String(input.trigger || "").trim();
    const content = String(input.replyContent || "").trim();
    if (!trigger || trigger.length > 100 || !content || content.length > 4000) throw Error("أدخل كوداً ومحتوى صالحين");
    if (!["exact", "contains", "starts", "ends"].includes(input.matchType)
      || !["text", "rotating", "ai", "image"].includes(input.replyType)
      || typeof input.enabled !== "boolean") throw Error("إعدادات الكود غير صالحة");
    if (!id && codes.length >= 100) throw Error("الحد الأقصى 100 كود");
    const item = {
      id: id || randomUUID(),
      trigger,
      replyContent: content,
      matchType: input.matchType,
      replyType: input.replyType,
      enabled: input.enabled,
    };
    save(uid, phone, { customCodes: codes.some((entry) => entry.id === item.id)
      ? codes.map((entry) => entry.id === item.id ? item : entry)
      : [...codes, item] });
    return { ok: true, id: item.id };
  }

  function remove(uid, phone, id) {
    const current = settings(uid, phone);
    const codes = Array.isArray(current.customCodes) ? current.customCodes : [];
    if (!codes.some((item) => item.id === id)) throw Error("الكود غير موجود");
    save(uid, phone, { customCodes: codes.filter((item) => item.id !== id) });
    return { ok: true };
  }

  function group(uid, phone, jid) {
    settings(uid, phone);
    const value = String(jid || "").trim();
    if (value && !/^[A-Za-z0-9._:-]{3,128}@g\.us$/.test(value)) throw Error("معرف المجموعة غير صالح");
    save(uid, phone, { linkVideoGroupJid: value || null });
    return { ok: true };
  }

  async function pairing(uid, phone) {
    const number = String(phone || "").replace(/\D/g, "");
    if (number.length < 7 || number.length > 15) throw Error("أدخل رقم الهاتف مع رمز الدولة");
    const session = inMemoryDB?.sessions?.get(String(uid));
    const sock = session?.sock || (session && typeof session.requestPairingCode === "function" ? session : null);
    if (!sock?.requestPairingCode) throw Error("لا توجد جلسة واتساب نشطة لهذا الحساب");
    return { code: await sock.requestPairingCode(number) };
  }

  async function aiImage(uid, phone, input = {}) {
    settings(uid, phone);
    const prompt = String(input.prompt || "").trim();
    const to = String(input.to || "").trim();
    if (!prompt || prompt.length > 2000) throw Error("اكتب وصفاً صالحاً للصورة");
    if (to && !/^[A-Za-z0-9._:-]{3,128}@(g\.us|s\.whatsapp\.net)$/.test(to)) throw Error("وجهة الإرسال غير صالحة");
    if (typeof metaAiImage !== "function") throw Error("خدمة Meta AI للصور غير جاهزة");
    const result = await metaAiImage({ uid: String(uid), phone, prompt, to });
    const buffer = result?.buffer;
    const bytes = Buffer.isBuffer(buffer) ? buffer.length : buffer instanceof Uint8Array ? buffer.byteLength : 0;
    if (!bytes) throw Error("لم تصل bytes صورة فعلية من Meta AI");
    return { ok: true, via: "Meta AI", bytes };
  }

  async function groups(uid, phone) {
    const owner = user(uid) || {};
    if (phone && !owner.whatsappNumbers?.some((item) => item.number === phone)) throw Error("الرقم غير مرتبط بحسابك");
    const session = inMemoryDB?.sessions?.get?.(String(uid));
    const sock = session?.sock || (session && typeof session.sendMessage === "function" ? session : null);
    let list = Array.isArray(inMemoryDB?.groupsCache?.get?.(String(uid))) ? inMemoryDB.groupsCache.get(String(uid)) : [];
    let fetched = false;
    if (sock?.groupFetchAllParticipating) {
      try {
        const result = await sock.groupFetchAllParticipating();
        const rows = result ? Object.values(result) : [];
        if (rows.length) {
          list = rows;
          fetched = true;
          try { inMemoryDB.groupsCache.set(String(uid), rows); } catch {}
        }
      } catch {}
    }
    const pins = new Set(listPins(uid).map(String));
    const sorted = sortGroups(Array.isArray(list) ? list : [], pins);
    return {
      groups: sorted.map((item) => ({
        id: String(item.id || item.jid || ""),
        subject: String(item.subject || item.name || item.title || item.id || ""),
        size: Number(item.size || (Array.isArray(item.participants) ? item.participants.length : 0) || 0),
        pinned: pins.has(String(item.id || item.jid || "")),
      })).filter((item) => item.id),
      total: sorted.length,
      online: Boolean(sock),
      fetched,
    };
  }

  return { overview, feature, custom, remove, group, pairing, aiImage, groups };
}
