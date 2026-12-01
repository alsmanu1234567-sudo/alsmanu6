// WA→Telegram policy is scoped to the unknown-person rule. Ordinary Telegram
// bot traffic, the view-once/copy UIs, and normal WhatsApp→WhatsApp forwarding
// remain available; only their cross-platform send ingress is gated when the
// source is an unknown person.
export const WA_TO_TELEGRAM_ENABLED = true;
export const UNKNOWN_PERSON_WA_TO_TELEGRAM_ENABLED = false;
export const WA_TO_TELEGRAM_DISABLED_REASON = 'تحويل WA→Telegram للأشخاص غير المعروفين معطّل';
// Kept for compatibility with older callers; this is not used to disable the
// ordinary forwarding pipeline.
export const WA_TO_TELEGRAM_HARD_DISABLED_REASON = 'تحويل WhatsApp إلى Telegram معطّل نهائياً';

export function assertWaToTelegramDisabled() {
  throw new Error(WA_TO_TELEGRAM_HARD_DISABLED_REASON);
}

/**
 * `context.unknownPerson` is supplied only by an incoming-person ingress.
 * Unknown people are blocked by default; the per-user policy may explicitly
 * allow that class again. Omitting the context preserves the existing general
 * WA→Telegram bridge.
 */
export function canForwardWaToTelegram(context = {}) {
  if (!WA_TO_TELEGRAM_ENABLED) return false;
  const unknown = context?.unknownPerson === true || context?.isKnownPerson === false;
  if (!unknown) return true;
  const policy = context?.unknownPersonPolicy;
  if (policy && policy.blockUnknownWaToTelegram === false) return true;
  return UNKNOWN_PERSON_WA_TO_TELEGRAM_ENABLED;
}

export function waToTelegramDisabledResult(extra = {}) {
  return {
    ok: false,
    sent: false,
    disabled: true,
    reason: WA_TO_TELEGRAM_DISABLED_REASON,
    code: 'UNKNOWN_PERSON_WA_TO_TELEGRAM_DISABLED',
    ...extra,
  };
}

export function blockWaToTelegram(extra = {}) {
  return waToTelegramDisabledResult(extra);
}

export function isTelegramTransport(value) {
  return isWaToTelegramRule(value && typeof value === 'object' ? value : { transport: value });
}

/** Only classify an explicit Telegram transport as a cross-platform rule. */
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
