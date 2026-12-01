/**
 * dist/reply-test.mjs
 * ─────────────────────────
 * المسؤولية: إرسال «رد تجريبي» فعلي عبر واتساب لاختبار نوع الرد (بطاقات/أزرار/نص+صورة)
 *            وإرجاع الطريقة التي نجحت أو رسالة الخطأ الحقيقية.
 * تعتمد على: services/auto-reply-carousel.mjs، services/auto-reply-interactive.mjs، services/reply-media.mjs
 * Exports: webReplyTest
 */
import { sendCarouselAutoReply, carouselFallback, describeCarousel } from '../services/auto-reply-carousel.mjs';
import { sendInteractiveAutoReply, formatInteractiveFallback } from '../services/auto-reply-interactive.mjs';
import { readImageRef } from '../services/reply-media.mjs';
import { webResolveActiveSocket } from './handlers/groups-handler.mjs';
import { matchesAutoReplyRule, isUnknownReplyTarget } from '../services/auto-reply-routing.mjs';

const INTERACTIVE_TYPES = new Set(['button_quick', 'button_url', 'button_list']);

function ownJid(sock) {
  const user = sock?.user || {};
  // Baileys can expose the phone as pn/phoneNumber while id is a device JID;
  // prefer a phone JID and preserve a LID when that is all the socket has.
  for (const candidate of [user.pn, user.phoneNumber, user.jid, user.id]) {
    const raw = String(candidate || '').trim();
    const at = raw.lastIndexOf('@');
    if (at < 1) continue;
    const left = raw.slice(0, at).replace(/:\d+$/, '');
    const domain = raw.slice(at + 1).toLowerCase();
    if (domain === 's.whatsapp.net' || domain === 'c.us') {
      const digits = left.replace(/\D/g, '');
      if (digits) return `${digits}@s.whatsapp.net`;
    }
    if (domain === 'lid' && left) return `${left}@lid`;
  }
  return '';
}

export async function webReplyTest(userId, rule, { groupId = null, phoneNumber = null } = {}) {
  if (!rule || typeof rule !== 'object') throw new Error('الرد غير موجود');
  const uid = String(userId);
  const sock = await webResolveActiveSocket(uid, phoneNumber);
  if (!sock) throw new Error('لا يوجد رقم واتساب متصل الآن');
  const group = String(groupId || '').trim();
  const target = group.endsWith('@g.us') ? group : ownJid(sock);
  if (!target) throw new Error('تعذّر تحديد رقم الإرسال');

  // Build the same shape that the live ingress path receives, then run the
  // shared target/scope/trigger matcher before sending anything. This keeps
  // the web button from testing a raw send while silently exercising a rule
  // that could never match an incoming message.
  const unknown = isUnknownReplyTarget(rule);
  const configuredTarget = Array.isArray(rule.targetNumbers) && rule.targetNumbers[0]
    ? `${String(rule.targetNumbers[0]).replace(/\D/g, '')}@s.whatsapp.net`
    : '';
  const probeJid = group.endsWith('@g.us')
    ? group
    : (configuredTarget || target);
  const probeText = String(rule.trigger || '').trim() || 'اختبار';
  const probe = {
    key: {
      remoteJid: probeJid,
      participant: group.endsWith('@g.us') ? '999999999999@s.whatsapp.net' : probeJid,
      fromMe: String(rule.target || '').toLowerCase() === 'self' || String(rule.target || '').toLowerCase() === 'all',
    },
    message: { conversation: probeText },
    // A synthetic unknown sender is deliberately absent from the Persons list.
    isKnownPerson: !unknown,
    unknownPersonPolicy: { blockUnknownAutoReplies: false },
  };
  const matchProbe = matchesAutoReplyRule(rule, probe, probeText);
  const started = Date.now();
  const base = {
    target,
    type: rule.replyType,
    ruleId: rule.id,
    matchProbe,
    simulatedIncoming: {
      remoteJid: probe.key.remoteJid,
      fromMe: probe.key.fromMe,
      text: probeText,
    },
  };
  try {
    if (rule.replyType === 'carousel') {
      const sent = await sendCarouselAutoReply(sock, target, rule, { userId: uid });
      return {
        ok: true,
        ...base,
        strategy: sent.strategy,
        cards: sent.cards,
        plan: describeCarousel(rule.replyContent),
        ms: Date.now() - started,
      };
    }
    if (INTERACTIVE_TYPES.has(rule.replyType)) {
      let image = null;
      if (rule.imageRef) image = (await readImageRef(uid, rule.imageRef).catch(() => null))?.buffer || null;
      const sent = await sendInteractiveAutoReply(sock, target, rule, { image });
      return {
        ok: true,
        ...base,
        strategy: 'interactive',
        messageId: sent?.messageId || null,
        withImage: Boolean(image),
        ms: Date.now() - started,
      };
    }
    const image = rule.imageRef ? await readImageRef(uid, rule.imageRef).catch(() => null) : null;
    let text = String(rule.replyContent || '').slice(0, 4000);
    if (!text || text.startsWith('__')) text = '✅ اختبار رد من لوحة الردود';
    const sent = image?.buffer?.length
      ? await sock.sendMessage(target, { image: image.buffer, caption: text, mimetype: image.mimetype })
      : await sock.sendMessage(target, { text });
    return {
      ok: true,
      ...base,
      strategy: 'text',
      messageId: sent?.key?.id || null,
      withImage: Boolean(image?.buffer?.length),
      ms: Date.now() - started,
    };
  } catch (error) {
    let hint = '';
    try {
      if (rule.replyType === 'carousel') hint = carouselFallback(rule).slice(0, 300);
      else if (INTERACTIVE_TYPES.has(rule.replyType)) hint = formatInteractiveFallback(rule).slice(0, 300);
    } catch {
      hint = '';
    }
    return {
      ok: false,
      ...base,
      error: String(error?.message || error).slice(0, 400),
      fallbackPreview: hint,
      ms: Date.now() - started,
    };
  }
}
