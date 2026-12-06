import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakePassagesIn, rankFakePassages } from '../src/agent/fake-llm.js';

const context = [
  '[S1] Registre RH | corpus : interne | type : document | date : 2026-12-01',
  'Conservation des candidatures.',
  '[S2] RGPD 33 — Article 33 du RGPD | corpus : juridique | type : regulation | date : 2016-04-27',
  'Notification à l\'autorité de contrôle dans les 72 heures.',
].join('\n');

test('le modèle factice cite d\'abord les textes juridiques pour une question de conformité', () => {
  const passages = fakePassagesIn(context);
  assert.deepEqual(passages.map((p) => [p.id, p.legal]), [['S1', false], ['S2', true]]);
  assert.deepEqual(rankFakePassages(passages, 'conformite').map((p) => p.id), ['S2', 'S1']);
  assert.deepEqual(rankFakePassages(passages, 'tresorier').map((p) => p.id), ['S1', 'S2']);
});
