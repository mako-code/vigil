/**
 * Refuses a peer of another protocol at the handshake, naming the side to upgrade (handshake.ts
 * protocolRefusal). The server's ServerUnreachable alert and its page say that sentence in the reader's language
 * (text.ts reachWords): here in English and German, as Core's dialer receives it ("Rejected: …").
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protocolRefusal } from '../src/node/handshake.ts';
import { PROTOCOL_VERSION } from '../src/protocol.ts';
import { reachWords } from '../src/text.ts';

test('an older agent refused by Core reads as itself in English, and in German', () => {
  const e = protocolRefusal(PROTOCOL_VERSION - 1, 'agent');
  assert.equal(reachWords(e, 'en'), e);
  assert.equal(
    reachWords(e, 'de'),
    `Der Agent spricht Protokoll ${PROTOCOL_VERSION - 1}; diese Seite spricht nur Protokoll ${PROTOCOL_VERSION}: Aktualisiere diesen Agent auf die Version von Core`,
  );
});

test('Core refused by a newer agent: the dialer\'s "Rejected: …" names Core to upgrade, in both languages', () => {
  const e = `Rejected: ${protocolRefusal(PROTOCOL_VERSION - 1, 'core')}`;
  assert.match(
    reachWords(e, 'en'),
    new RegExp(
      `^The Core speaks protocol ${PROTOCOL_VERSION - 1}; this side speaks protocol ${PROTOCOL_VERSION} only: upgrade Core to this agent's version$`,
    ),
  );
  assert.match(
    reachWords(e, 'de'),
    /^Core spricht Protokoll \d+; diese Seite spricht nur Protokoll \d+: Aktualisiere Core auf die Version dieses Agents$/,
  );
});

test('a hello with no protocol number is said too', () => {
  assert.match(reachWords(protocolRefusal(undefined, 'agent'), 'de'), /^Der Agent spricht keine Protokollnummer; /);
});
