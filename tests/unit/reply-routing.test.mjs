import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  matchesAutoReplyRule,
  matchesReplyTarget,
  matchesReplyTrigger,
} from '../../services/auto-reply-routing.mjs';

test('unknown-person wildcard matches only an unknown private sender', () => {
  const rule = { target: 'unknown', trigger: '', triggerType: 'exact', scope: 'private', isActive: true };
  const privateUnknown = { key: { remoteJid: '249900000001@s.whatsapp.net', fromMe: false }, isKnownPerson: false };
  const privateKnown = { key: { remoteJid: '249900000002@s.whatsapp.net', fromMe: false }, isKnownPerson: true };
  const groupParticipant = { key: { remoteJid: '120363000000001@g.us', participant: '249900000001@s.whatsapp.net', fromMe: false }, isKnownPerson: false };

  assert.equal(matchesReplyTrigger(rule, ''), true);
  assert.equal(matchesAutoReplyRule(rule, privateUnknown, ''), true);
  assert.equal(matchesAutoReplyRule(rule, privateKnown, ''), false);
  assert.equal(matchesAutoReplyRule(rule, groupParticipant, ''), false);
  assert.equal(matchesReplyTarget(rule, { ...privateUnknown, unknownPersonPolicy: { blockUnknownAutoReplies: true } }), false);
});

test('private, specific, and self targets use the same target matcher', () => {
  const privateMessage = { key: { remoteJid: '249900000001@s.whatsapp.net', fromMe: false } };
  assert.equal(matchesAutoReplyRule({ target: 'specific', targetNumbers: ['+249 900 000 001'], trigger: 'hello', triggerType: 'exact', scope: 'private' }, privateMessage, 'hello'), true);
  assert.equal(matchesAutoReplyRule({ target: 'multiple', targetNumbers: ['249900000002'], trigger: 'hello', triggerType: 'exact' }, privateMessage, 'hello'), false);
  assert.equal(matchesReplyTarget({ target: 'self' }, { key: { remoteJid: '249900000000@s.whatsapp.net', fromMe: true } }), true);
});

test('live dispatcher uses the shared extractor and does not discard unknown media wildcard before matching', () => {
  const source = readFileSync(new URL('../../dist/index.mjs', import.meta.url), 'utf8');
  assert.match(source, /const text = extractText\(msg\);/);
  assert.match(source, /if \(!text\) \{\s*await runAutoReplies\(sock, msg, text, senderName\);/);
  assert.match(source, /matchesReplyTrigger\(reply, text\)/);
});
