import assert from 'node:assert/strict';
import test from 'node:test';
import { findMemberByNameOrEmail, SEED_ORG_MEMBERS } from '../src/governance/org.js';
import { resolveAlertRecipients, withRecipients } from '../src/governance/routing.js';
import { canViewAlert, canViewOrg, selectCandidateProcesses } from '../src/governance/service.js';
import { SEED_PROCESSES } from '../src/governance/store.js';
import { EMPTY_SCOPE, type AlertRecord, type ProcessRecord } from '../src/governance/types.js';
import { event } from './helpers.js';

const TECH_PROC: ProcessRecord = {
  id: 'proc-tech-owned',
  title: 'Déploiement & revue de code SEPA',
  department: 'Ingénierie',
  summary: 'Revue croisée obligatoire avant toute mise en production SEPA.',
  owner: 'Thomas Bernard',
  status: 'validated',
  version: 1,
  appliesTo: EMPTY_SCOPE,
  calls: [],
  sourceKind: 'report',
  sourceLabel: 'Audit Tech',
  steps: ['Revue croisée par un pair', 'Déploiement staging puis production'],
  rules: [
    { id: 'r-tech-1', text: 'Aucune mise en production sans revue documentée.', severity: 'critical' },
  ],
  targetRoles: ['direction', 'tech'],
  updatedAt: '2026-12-05T08:00:00.000Z',
};

const FINANCE_PROC: ProcessRecord = {
  id: 'proc-fin-owned',
  title: 'Validation des factures fournisseurs',
  department: 'Finance',
  summary: 'Double validation au-delà de 2 500 €.',
  owner: 'Claire Laurent',
  status: 'validated',
  version: 1,
  appliesTo: EMPTY_SCOPE,
  calls: [],
  sourceKind: 'google',
  sourceLabel: 'Drive Finance',
  steps: ['Vérification devis', 'Double validation écrite'],
  rules: [
    { id: 'r-fin-1', text: 'Double validation requise > 2 500 €.', severity: 'critical' },
  ],
  targetRoles: ['direction', 'finance'],
  updatedAt: '2026-12-05T08:00:00.000Z',
};

const ALL_PROCS = [...SEED_PROCESSES, TECH_PROC, FINANCE_PROC];

test('findMemberByNameOrEmail matches name, accents, email, header format, id, and unique first name', () => {
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Marc Lefèvre')?.id, 'marc');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'marc lefevre')?.id, 'marc');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'marc.lefevre@cortex-demo.fr')?.id, 'marc');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Marc Lefèvre <marc.lefevre@cortex-demo.fr>')?.id, 'marc');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'claire')?.id, 'claire');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Alexandre')?.id, 'alexandre');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Camille (DPO)')?.id, 'camille');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Inconnu Total'), undefined);
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, ''), undefined);
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, undefined), undefined);
});

test('resolves literal names in prose only at word boundaries and avoids ambiguity', () => {
  const name = { id: 'anne', name: 'Anne A.+', email: 'anne@example.test', role: 'tech', department: 'Tech' };
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'À transmettre à Marc LEFÈVRE (Tech).')?.id, 'marc');
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'XMarc Lefèvre et Claire Laurentine'), undefined);
  assert.equal(findMemberByNameOrEmail(SEED_ORG_MEMBERS, 'Marc Lefèvre ou Claire Laurent'), undefined);
  assert.equal(findMemberByNameOrEmail([name], 'Responsable : Anne A.+')?.id, 'anne');
  assert.equal(findMemberByNameOrEmail([name], 'Responsable : Anne Axx'), undefined);
});

test('resolveAlertRecipients routes legal_risk to DPO (+ author & direct manager if known, no N+2)', () => {
  // Sans auteur connu : uniquement DPO/RH, aucune fuite vers Tech ni Finance
  const anon = resolveAlertRecipients(
    { kind: 'legal_risk' },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  assert.deepEqual(anon, ['camille']);
  assert.ok(!anon.includes('thomas'));
  assert.ok(!anon.includes('marc'));
  assert.ok(!anon.includes('claire'));
  assert.ok(!anon.includes('alexandre'));

  // Avec auteur Sophie (Finance, manager = Claire, N+2 = Alexandre)
  const withAuthor = resolveAlertRecipients(
    { kind: 'legal_risk', relatedPerson: 'Sophie Garnier' },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  assert.deepEqual(withAuthor.sort(), ['camille', 'claire', 'sophie']);
  // Pas de N+2 (alexandre) et pas de fuite vers Tech (thomas, marc, lucas)
  assert.ok(!withAuthor.includes('alexandre'));
  assert.ok(!withAuthor.includes('thomas'));
  assert.ok(!withAuthor.includes('marc'));
  assert.ok(!withAuthor.includes('lucas'));
});

test('resolveAlertRecipients routes knowledge_concentration to person + direct manager + DPO, never N+2 or finance', () => {
  const recipients = resolveAlertRecipients(
    { kind: 'knowledge_concentration', relatedPerson: 'Marc Lefèvre' },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  assert.deepEqual(recipients.sort(), ['camille', 'marc', 'thomas']);
  // Pas de N+2 : marc → thomas, mais PAS alexandre via la chaîne
  assert.ok(!recipients.includes('alexandre'));
  // Non-fuite inter-fonction et hors pair non concerné
  assert.ok(!recipients.includes('claire'));
  assert.ok(!recipients.includes('sophie'));
  assert.ok(!recipients.includes('lucas'));
});

test('resolveAlertRecipients routes process_drift to process owner + drift author & direct manager without cross-function leak or N+2', () => {
  // Écart Tech commis par Marc (manager Thomas) sur un processus détenu par Thomas
  const techDrift = resolveAlertRecipients(
    { kind: 'process_drift', relatedProcessId: TECH_PROC.id, relatedPerson: 'Marc Lefèvre' },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  // Dédupliqué (thomas = owner ET manager de marc)
  assert.deepEqual(techDrift.sort(), ['marc', 'thomas']);
  // Pas de N+2 (alexandre), pas de fuite Finance (claire, sophie) ni DPO (camille) ni autre dev (lucas)
  assert.ok(!techDrift.includes('alexandre'));
  assert.ok(!techDrift.includes('claire'));
  assert.ok(!techDrift.includes('sophie'));
  assert.ok(!techDrift.includes('camille'));
  assert.ok(!techDrift.includes('lucas'));

  // Écart Finance commis par Sophie (manager Claire) sur un processus détenu par Claire
  const financeDrift = resolveAlertRecipients(
    { kind: 'process_drift', relatedProcessId: FINANCE_PROC.id, relatedPerson: 'sophie.garnier@cortex-demo.fr' },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  assert.deepEqual(financeDrift.sort(), ['claire', 'sophie']);
  // Pas de fuite vers Tech ni DPO ni N+2
  assert.ok(!financeDrift.includes('alexandre'));
  assert.ok(!financeDrift.includes('thomas'));
  assert.ok(!financeDrift.includes('marc'));
  assert.ok(!financeDrift.includes('camille'));
});

test('canViewAlert grants direction everything, enforces recipients when non-empty, and keeps role fallback when empty', () => {
  const routedLegal: AlertRecord = withRecipients(
    {
      id: 'a-legal',
      kind: 'legal_risk',
      severity: 'critical',
      status: 'open',
      title: 'Fuite CSV',
      shortContext: 'RGPD',
      sourceLabel: 'Drive',
      sourceTool: 'google_drive',
      createdAt: '2026-12-05T10:00:00.000Z',
      rawExcerpt: 'CSV clients',
      targetRoles: ['direction', 'hr_dpo'],
    },
    SEED_ORG_MEMBERS,
    ALL_PROCS,
  );
  assert.deepEqual(routedLegal.recipients, ['camille']);
  assert.equal(canViewAlert({ id: 'alexandre', role: 'direction' }, routedLegal), true);
  assert.equal(canViewAlert({ id: 'camille', role: 'dpo' }, routedLegal), true);
  assert.equal(canViewAlert({ id: 'thomas', role: 'tech' }, routedLegal), false);
  assert.equal(canViewAlert({ id: 'claire', role: 'finance' }, routedLegal), false);

  // Alerte sans recipients (rétro-compat seed) → fallback sur targetRoles
  const legacyAlert: AlertRecord = { ...routedLegal, id: 'a-legacy', recipients: [], targetRoles: ['direction', 'finance'] };
  assert.equal(canViewAlert({ id: 'claire', role: 'finance' }, legacyAlert), true);
  assert.equal(canViewAlert({ id: 'thomas', role: 'tech' }, legacyAlert), false);
  assert.equal(canViewAlert({ id: 'alexandre', role: 'direction' }, legacyAlert), true);
});

test('canViewOrg allows direction, manager roles, and org managers, but denies non-managers', () => {
  assert.equal(canViewOrg({ id: 'alexandre', role: 'direction' }, SEED_ORG_MEMBERS), true);
  assert.equal(canViewOrg({ id: 'camille', role: 'dpo' }, SEED_ORG_MEMBERS), true);
  assert.equal(canViewOrg({ id: 'thomas', role: 'tech' }, SEED_ORG_MEMBERS), true); // manager de marc & lucas
  assert.equal(canViewOrg({ id: 'claire', role: 'finance' }, SEED_ORG_MEMBERS), true); // manager de sophie
  assert.equal(canViewOrg({ id: 'marc', role: 'tech' }, SEED_ORG_MEMBERS), false);
  assert.equal(canViewOrg({ id: 'sophie', role: 'finance' }, SEED_ORG_MEMBERS), false);
  assert.equal(canViewOrg({ id: 'lucas', role: 'tech' }, SEED_ORG_MEMBERS), false);
});

test('selectCandidateProcesses preselects up to 3 relevant validated processes by keywords', () => {
  const validated = ALL_PROCS.filter((p) => p.status === 'validated');
  const finEvent = event({
    title: 'Bon de commande fournisseur 4 800 €',
    content: 'Facture envoyée au fournisseur sans double validation écrite.',
  });
  const finCandidates = selectCandidateProcesses(finEvent, validated, 3);
  assert.ok(finCandidates.length >= 1 && finCandidates.length <= 3);
  assert.ok(finCandidates.some((p) => p.id === 'proc-billing-01'));

  const amountOnly = event({ title: null, content: '4 800\n\u00a0 € à confirmer.' });
  assert.deepEqual(selectCandidateProcesses(amountOnly, [FINANCE_PROC]).map((p) => p.id), [FINANCE_PROC.id]);

  const unrelatedEvent = event({
    title: 'Menu de la cafétéria',
    content: 'Salade niçoise et tarte aux pommes jeudi midi.',
  });
  assert.deepEqual(selectCandidateProcesses(unrelatedEvent, validated, 3), []);
});
