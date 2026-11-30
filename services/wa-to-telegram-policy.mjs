// WhatsApp -> Telegram is intentionally disabled for every ingress and UI path.
// Keep this policy independent from Telegram's normal bot features and from
// WhatsApp -> WhatsApp / WhatsApp channel rules.
export const WA_TO_TELEGRAM_ENABLED = false;
export const WA_TO_TELEGRAM_DISABLED_REASON = 'تحويل WhatsApp إلى Telegram معطّل نهائياً';

export function assertWaToTelegramDisabled() {
  if (!WA_TO_TELEGRAM_ENABLED) throw new Error(WA_TO_TELEGRAM_DISABLED_REASON);
  return true;
}

export function canForwardWaToTelegram() {
  return WA_TO_TELEGRAM_ENABLED;
}

export function waToTelegramDisabledResult(extra = {}) {
  return {
    ok: false,
    sent: false,
    disabled: true,
    reason: WA_TO_TELEGRAM_DISABLED_REASON,
    ...extra,
  };
}

/**
 * Only classify an explicit Telegram transport as WA->Telegram. Ordinary
 * WhatsApp forwarding (including @g.us and @newsletter) must remain enabled.
 */
export function isWaToTelegramRule(rule = {}) {
  const transport = String(
    rule.transport || rule.platform || rule.destinationType || rule.targetType || rule.routeType || '',
  ).toLowerCase();
  if (/(^|[-_:])(?:telegram|tg)(?:$|[-_:])/.test(transport)) return true;
  if (rule.toTelegram === true || rule.forwardToTelegram === true || rule.telegram === true) return true;
  const destination = String(rule.destination || rule.destJid || rule.target || '').trim().toLowerCase();
  return destination.startsWith('tg:')
    || destination.startsWith('telegram:')
    || destination.endsWith('@telegram')
    || destination.endsWith('@tg');
}
