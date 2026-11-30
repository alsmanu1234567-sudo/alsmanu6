// Known WhatsApp people are deliberately limited to direct chats and synced contacts.
// Group participants are not contacts merely because they appear in a group.

export function normalizeWaJid(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const at = raw.lastIndexOf('@');
  if (at < 1) return raw;
  const left = raw.slice(0, at).replace(/:(?:device|\d+)$/i, '');
  const domain = raw.slice(at + 1).toLowerCase();
  if (domain === 'c.us' || domain === 's.whatsapp.net') return `${left}@s.whatsapp.net`;
  if (domain === 'lid') return `${left}@lid`;
  return raw;
}

export function isPrivateWaJid(value) {
  const jid = normalizeWaJid(value);
  return /@(s\.whatsapp\.net|lid)$/i.test(jid);
}

function numberKey(value) {
  const jid = normalizeWaJid(value);
  return jid.split('@')[0].replace(/\D/g, '');
}

function add(map, item, source) {
  const jid = normalizeWaJid(item?.jid || item?.id || item?.key?.remoteJid);
  if (!isPrivateWaJid(jid)) return;
  const key = numberKey(jid) || jid;
  const current = map.get(key) || { jid, name: '', msgCount: 0, lastSeen: null, sources: [] };
  const candidateName = String(item?.name || item?.notify || item?.verifiedName || item?.subject || '').trim();
  if (candidateName && (!current.name || current.name === key)) current.name = candidateName;
  const count = Number(item?.msgCount ?? item?.count ?? 0);
  if (Number.isFinite(count) && count > current.msgCount) current.msgCount = count;
  if (item?.lastSeen && (!current.lastSeen || String(item.lastSeen) > String(current.lastSeen))) current.lastSeen = item.lastSeen;
  if (source && !current.sources.includes(source)) current.sources.push(source);
  map.set(key, current);
}

/**
 * Merge synced contacts with direct chats known by the chat log.
 * The function never emits @g.us participants, newsletters, status or bots.
 */
export function buildKnownWaPeople({ contacts = [], chats = [] } = {}) {
  const map = new Map();
  for (const item of Array.isArray(contacts) ? contacts : []) add(map, item, 'contact');
  for (const item of Array.isArray(chats) ? chats : []) add(map, item, 'chat');
  return [...map.values()]
    .map((item) => ({
      ...item,
      name: item.name || item.jid.split('@')[0],
      sources: [...item.sources],
    }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'));
}

export function knownWaJidSet({ contacts = [], chats = [] } = {}) {
  return new Set(buildKnownWaPeople({ contacts, chats }).map((person) => normalizeWaJid(person.jid)));
}

export function isKnownWaPerson(jid, { contacts = [], chats = [], knownJids = null } = {}) {
  const normalized = normalizeWaJid(jid);
  if (!isPrivateWaJid(normalized)) return false;
  if (knownJids) {
    return knownJids.has(normalized) || knownJids.has(normalized.split('@')[0]);
  }
  return knownWaJidSet({ contacts, chats }).has(normalized);
}

/**
 * Returns a stable snapshot used before recording a newly received message.
 * Callers can pass the current direct chat list; the current message must not
 * be added to that list before this check when classifying unknown people.
 */
export function knownWaPeopleSnapshot({ contacts = [], chats = [] } = {}) {
  const people = buildKnownWaPeople({ contacts, chats });
  return { people, jids: new Set(people.map((person) => normalizeWaJid(person.jid))) };
}
