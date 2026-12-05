import assert from 'node:assert/strict';
import test from 'node:test';
import type { LlmChunk, LlmClient } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import {
  effectiveRules,
  inheritedRules,
  processAncestors,
  processLevel,
  wouldCreateCycle,
} from '../src/governance/hierarchy.js';
import { SEED_ORG_MEMBERS } from '../src/governance/org.js';
import { MemoryGovernanceStore, SEED_ROOT_PROCESS_ID } from '../src/governance/store.js';
import { EMPTY_SCOPE, type ProcessRecord } from '../src/governance/types.js';

const TOKEN = 'x'.repeat(32);

function authHeaders(id: string, role: string) {
  return {
    'x-user-id': id,
    'x-user-email': `${id}@cortex-demo.fr`,
    'x-user-role': role,
    'content-type': 'application/json',
  };
}

function makeProcess(overrides: Partial<ProcessRecord> & Pick<ProcessRecord, 'id' | 'title'>): ProcessRecord {
  return {
    department: 'Direction',
    summary: 'Résumé',
    owner: 'Alexandre Moreau',
    status: 'validated',
    version: 1,
    appliesTo: EMPTY_SCOPE,
    calls: [],
    sourceKind: 'google',
    sourceLabel: 'Drive',
    steps: ['Étape 1'],
    rules: [{ id: `r-${overrides.id}`, text: `Règle de ${overrides.title}`, severity: 'critical' }],
    targetRoles: ['direction'],
    updatedAt: '2026-12-05T10:00:00.000Z',
    ...overrides,
  };
}

function makeApp(llm?: LlmClient) {
  const governance = new MemoryGovernanceStore(true);
  const app = createApp({
    internalToken: TOKEN,
    governance,
    ...(llm ? { agent: { llm, search: async () => [] } } : {}),
  });
  return { app, governance };
}

test('hierarchy pure functions: ancestors, level, inheritedRules order, effectiveRules, and cycle detection', () => {
  const root = makeProcess({
    id: 'p-root',
    title: 'Entreprise',
    rules: [
      { id: 'r-root-1', text: 'Règle racine 1', severity: 'critical' },
      { id: 'r-root-2', text: 'Règle racine 2', severity: 'warning' },
    ],
  });
  const dept = makeProcess({
    id: 'p-dept',
    parentId: 'p-root',
    title: 'Tech',
    department: 'Tech',
    rules: [{ id: 'r-dept-1', text: 'Règle Tech 1', severity: 'critical' }],
  });
  const team = makeProcess({
    id: 'p-team',
    parentId: 'p-dept',
    title: 'SEPA',
    department: 'Tech',
    rules: [{ id: 'r-team-1', text: 'Règle SEPA 1', severity: 'warning' }],
  });
  const all = [root, dept, team];

  // Ancêtres : du parent direct jusqu'à la racine
  assert.deepEqual(processAncestors(root, all).map((p) => p.id), []);
  assert.deepEqual(processAncestors(dept, all).map((p) => p.id), ['p-root']);
  assert.deepEqual(processAncestors(team, all).map((p) => p.id), ['p-dept', 'p-root']);

  // Niveaux : 0 = racine
  assert.equal(processLevel(root, all), 0);
  assert.equal(processLevel(dept, all), 1);
  assert.equal(processLevel(team, all), 2);

  // Règles héritées : de la racine vers le parent direct
  const teamInherited = inheritedRules(team, all);
  assert.deepEqual(
    teamInherited.map((r) => ({ id: r.id, fromProcessId: r.fromProcessId, fromProcessTitle: r.fromProcessTitle })),
    [
      { id: 'r-root-1', fromProcessId: 'p-root', fromProcessTitle: 'Entreprise' },
      { id: 'r-root-2', fromProcessId: 'p-root', fromProcessTitle: 'Entreprise' },
      { id: 'r-dept-1', fromProcessId: 'p-dept', fromProcessTitle: 'Tech' },
    ],
  );
  assert.deepEqual(inheritedRules(root, all), []);

  // Règles effectives : héritées + propres
  assert.deepEqual(
    effectiveRules(team, all).map((r) => r.id),
    ['r-root-1', 'r-root-2', 'r-dept-1', 'r-team-1'],
  );

  // Détection de cycle
  assert.equal(wouldCreateCycle('p-root', 'p-root', all), true);
  assert.equal(wouldCreateCycle('p-root', 'p-dept', all), true);
  assert.equal(wouldCreateCycle('p-root', 'p-team', all), true);
  assert.equal(wouldCreateCycle('p-dept', 'p-team', all), true);
  assert.equal(wouldCreateCycle('p-team', 'p-root', all), false);
  assert.equal(wouldCreateCycle('p-new', 'p-team', all), false);
  assert.equal(wouldCreateCycle('p-root', null, all), false);

  // Protection contre un cycle existant dans les données
  const cycA = makeProcess({ id: 'cyc-a', title: 'A', parentId: 'cyc-b' });
  const cycB = makeProcess({ id: 'cyc-b', title: 'B', parentId: 'cyc-a' });
  assert.deepEqual(processAncestors(cycA, [cycA, cycB]).map((p) => p.id), ['cyc-b']);
  assert.equal(processLevel(cycA, [cycA, cycB]), 1);
});

test('pyramidal permissions: direction root, thomas Tech child, thomas without parentId 400, marc 403, Finance edit 403', async () => {
  const { app } = makeApp();

  // Direction crée une racine
  const rootRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Politique sécurité groupe',
      department: 'Direction',
      summary: 'Exigences de sécurité de l’entreprise',
      steps: ['Revue sécurité annuelle'],
      rules: [{ id: 'r-sec-root', text: 'Authentification MFA obligatoire sur tous les accès.', severity: 'critical' }],
    }),
  });
  assert.equal(rootRes.status, 201);
  const { process: createdRoot } = await rootRes.json() as {
    process: { id: string; parentId: string | null; level: number; inheritedRules: unknown[] };
  };
  assert.equal(createdRoot.parentId, null);
  assert.equal(createdRoot.level, 0);
  assert.deepEqual(createdRoot.inheritedRules, []);
  const validateRoot = await app.request(`/processes/${createdRoot.id}/validate`, {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(validateRoot.status, 200);

  // Thomas (tech, a des subordonnés) crée un enfant sous cette racine : department forcé à Tech
  const childRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      parentId: createdRoot.id,
      title: 'Sécurité des déploiements CI/CD',
      department: 'Finance', // tentative hors périmètre → forcé à Tech
      summary: 'Déclinaison Tech de la politique sécurité',
      steps: ['Vérifier MFA avant déploiement'],
      rules: [{ id: 'r-sec-tech', text: 'Aucune clé SSH sans MFA sur les serveurs de production.', severity: 'critical' }],
    }),
  });
  assert.equal(childRes.status, 201);
  const { process: techChild } = await childRes.json() as {
    process: {
      id: string;
      parentId: string | null;
      department: string;
      level: number;
      inheritedRules: Array<{ id: string; fromProcessId: string; fromProcessTitle: string }>;
    };
  };
  assert.equal(techChild.parentId, createdRoot.id);
  assert.equal(techChild.department, 'Tech');
  assert.equal(techChild.level, 1);
  assert.equal(techChild.inheritedRules.length, 1);
  assert.equal(techChild.inheritedRules[0]?.id, 'r-sec-root');
  assert.equal(techChild.inheritedRules[0]?.fromProcessId, createdRoot.id);

  // Thomas sans parentId → 400 parent_required
  const noParentRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      title: 'Processus Tech orphelin',
      department: 'Tech',
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(noParentRes.status, 400);
  assert.equal(((await noParentRes.json()) as { error: string }).error, 'parent_required');

  // Marc (tech, pas de subordonné) → 403 sur GET et POST /processes
  const marcGet = await app.request('/processes', { headers: authHeaders('marc', 'tech') });
  assert.equal(marcGet.status, 403);
  const marcPost = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('marc', 'tech'),
    body: JSON.stringify({
      parentId: createdRoot.id,
      title: 'Interdit',
      department: 'Tech',
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(marcPost.status, 403);

  // Thomas ne peut pas modifier, valider ni supprimer un processus Finance → 403
  const editFinance = await app.request('/processes/proc-billing-01', {
    method: 'PUT',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      title: 'Piratage Finance',
      department: 'Finance',
      steps: ['Étape 1'],
      rules: [{ id: 'r-hack', text: 'Pas de contrôle', severity: 'warning' }],
    }),
  });
  assert.equal(editFinance.status, 403);

  const deleteFinance = await app.request('/processes/proc-billing-01', {
    method: 'DELETE',
    headers: authHeaders('thomas', 'tech'),
  });
  assert.equal(deleteFinance.status, 403);

  // Thomas ne peut pas non plus rattacher un enfant sous un processus Finance invisible → 403
  const childUnderFinance = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      parentId: 'proc-billing-01',
      title: 'Sous-processus illégal',
      department: 'Tech',
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(childUnderFinance.status, 403);

  // Thomas peut modifier son propre processus Tech
  const editOwn = await app.request(`/processes/${techChild.id}`, {
    method: 'PUT',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      title: 'Sécurité des déploiements CI/CD v2',
      department: 'Tech',
      steps: ['Vérifier MFA', 'Revue par un pair'],
      rules: [{ id: 'r-sec-tech', text: 'MFA + revue obligatoire.', severity: 'critical' }],
    }),
  });
  assert.equal(editOwn.status, 200);
  const editedBody = await editOwn.json() as { process: { parentId: string | null; level: number; title: string } };
  assert.equal(editedBody.process.parentId, createdRoot.id);
  assert.equal(editedBody.process.level, 1);
  assert.equal(editedBody.process.title, 'Sécurité des déploiements CI/CD v2');
});

test('GET /processes exposes inheritedRules and enforces validation/deletion/cycle/parent integrity', async () => {
  const { app } = makeApp();

  // Seed hiérarchique dans GET /processes : racine + enfants avec inheritedRules
  const listRes = await app.request('/processes', { headers: authHeaders('alexandre', 'direction') });
  assert.equal(listRes.status, 200);
  const { processes } = await listRes.json() as {
    processes: Array<{
      id: string;
      parentId: string | null;
      level: number;
      inheritedRules: Array<{ id: string; fromProcessId: string; fromProcessTitle: string }>;
    }>;
  };
  const seedRoot = processes.find((p) => p.id === SEED_ROOT_PROCESS_ID);
  const seedBilling = processes.find((p) => p.id === 'proc-billing-01');
  const seedSepa = processes.find((p) => p.id === 'proc-sepa-02');
  assert.ok(seedRoot);
  assert.equal(seedRoot.parentId, null);
  assert.equal(seedRoot.level, 0);
  assert.deepEqual(seedRoot.inheritedRules, []);

  assert.ok(seedBilling);
  assert.equal(seedBilling.parentId, SEED_ROOT_PROCESS_ID);
  assert.equal(seedBilling.level, 1);
  assert.ok(seedBilling.inheritedRules.length >= 2);
  assert.equal(seedBilling.inheritedRules[0]?.fromProcessId, SEED_ROOT_PROCESS_ID);

  assert.ok(seedSepa);
  assert.equal(seedSepa.parentId, SEED_ROOT_PROCESS_ID);
  assert.equal(seedSepa.level, 1);

  // Visibilité non-direction : Thomas voit la racine + Tech, pas Finance ni RGPD
  const thomasList = await (await app.request('/processes', { headers: authHeaders('thomas', 'tech') })).json() as {
    processes: Array<{ id: string; inheritedRules: unknown[] }>;
  };
  const thomasIds = thomasList.processes.map((p) => p.id);
  assert.ok(thomasIds.includes(SEED_ROOT_PROCESS_ID));
  assert.ok(thomasIds.includes('proc-sepa-02'));
  assert.ok(!thomasIds.includes('proc-billing-01'));
  assert.ok(!thomasIds.includes('proc-rgpd-03'));

  // Parent inexistant → 400 unknown_parent
  const unknownParentRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      parentId: 'proc-does-not-exist',
      title: 'Enfant orphelin',
      department: 'Tech',
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(unknownParentRes.status, 400);
  assert.equal(((await unknownParentRes.json()) as { error: string }).error, 'unknown_parent');

  // Parent draft + enfant draft : valider l'enfant → 409 parent_not_validated
  const rootInput = {
    title: 'Politique IA (brouillon)',
    department: 'Direction',
    steps: ['Revue direction'],
    rules: [{ id: 'r-ai-1', text: 'Ne pas saisir de données confidentielles dans un outil non validé.', severity: 'critical' }],
  };
  const draftRootRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify(rootInput),
  });
  assert.equal(draftRootRes.status, 201);
  const { process: draftRoot } = await draftRootRes.json() as { process: { id: string } };

  const draftChildRes = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      parentId: draftRoot.id,
      title: 'Usage IA en ingénierie',
      department: 'Tech',
      steps: ['Revue code généré'],
      rules: [{ id: 'r-ai-tech', text: 'Revue humaine obligatoire du code généré.', severity: 'critical' }],
    }),
  });
  assert.equal(draftChildRes.status, 201);
  const { process: draftChild } = await draftChildRes.json() as { process: { id: string } };

  const validateChildBeforeParent = await app.request(`/processes/${draftChild.id}/validate`, {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
  });
  assert.equal(validateChildBeforeParent.status, 409);
  assert.equal(((await validateChildBeforeParent.json()) as { error: string }).error, 'parent_not_validated');

  // Cycle : tenter de rattacher draftRoot sous draftChild → 400 cycle
  const cycleRes = await app.request(`/processes/${draftRoot.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      parentId: draftChild.id,
      title: 'Politique IA (brouillon)',
      department: 'Direction',
      steps: ['Revue direction'],
      rules: [{ id: 'r-ai-1', text: 'Règle', severity: 'critical' }],
    }),
  });
  assert.equal(cycleRes.status, 400);
  assert.equal(((await cycleRes.json()) as { error: string }).error, 'cycle');

  // Supprimer un parent ayant des enfants → 409 has_children
  const deleteParentRes = await app.request(`/processes/${draftRoot.id}`, {
    method: 'DELETE',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(deleteParentRes.status, 409);
  assert.equal(((await deleteParentRes.json()) as { error: string }).error, 'has_children');

  // Après validation du parent, sa révision en cours ne bloque pas la validation de l'enfant.
  const valParentRes = await app.request(`/processes/${draftRoot.id}/validate`, {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(valParentRes.status, 200);

  const editParentRes = await app.request(`/processes/${draftRoot.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({ ...rootInput, title: 'Politique IA (révision)' }),
  });
  assert.equal(editParentRes.status, 200);
  const { process: revisedParent } = await editParentRes.json() as { process: ProcessRecord };
  assert.equal(revisedParent.status, 'draft');
  assert.equal(revisedParent.version, 1);

  const valChildRes = await app.request(`/processes/${draftChild.id}/validate`, {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
  });
  assert.equal(valChildRes.status, 200);
  const valChildBody = await valChildRes.json() as {
    process: { status: string; parentId: string | null; level: number; inheritedRules: Array<{ id: string }> };
  };
  assert.equal(valChildBody.process.status, 'validated');
  assert.equal(valChildBody.process.parentId, draftRoot.id);
  assert.equal(valChildBody.process.level, 1);
  assert.deepEqual(valChildBody.process.inheritedRules.map((r) => r.id), ['r-ai-1']);

  // Après suppression de l'enfant, le parent peut être supprimé
  assert.equal((await app.request(`/processes/${draftChild.id}`, {
    method: 'DELETE',
    headers: authHeaders('thomas', 'tech'),
  })).status, 200);
  assert.equal((await app.request(`/processes/${draftRoot.id}`, {
    method: 'DELETE',
    headers: authHeaders('alexandre', 'direction'),
  })).status, 200);
});

test('POST /processes/draft with parentId injects parent effective rules into LLM prompt and supports no-LLM fallback', async () => {
  const capturedPrompts: Array<{ system: string; user: string }> = [];
  const fakeLlm: LlmClient = {
    async *stream(request): AsyncGenerator<LlmChunk> {
      capturedPrompts.push({
        system: request.messages.find((m) => m.role === 'system')?.content ?? '',
        user: request.messages.find((m) => m.role === 'user')?.content ?? '',
      });
      yield {
        type: 'text',
        text: JSON.stringify({
          title: 'Déploiement microservices SEPA',
          department: 'Finance', // sera forcé à Tech pour Thomas
          summary: 'Déclinaison opérationnelle pour les microservices SEPA.',
          steps: ['Revue croisée', 'Validation avant mise en production'],
          rules: [{ text: 'Exécuter les tests de non-régression avant tout déploiement.', severity: 'critical' }],
        }),
      };
    },
  };

  const { app } = makeApp(fakeLlm);
  const reportText = '1. Faire relire le changement.\n2. Vérifier les tests avant mise en production.';

  // Thomas sans parentId sur /processes/draft → 400 parent_required
  const missingParent = await app.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({ topic: 'Déploiement microservices', reportText, sourceKind: 'google' }),
  });
  assert.equal(missingParent.status, 400);
  assert.equal(((await missingParent.json()) as { error: string }).error, 'parent_required');

  // Thomas crée un brouillon enfant de proc-sepa-02 (qui hérite lui-même de proc-company-00)
  const draftRes = await app.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      topic: 'Déploiement microservices SEPA',
      reportText,
      sourceKind: 'google',
      parentId: 'proc-sepa-02',
    }),
  });
  assert.equal(draftRes.status, 201);
  const { process: draft } = await draftRes.json() as {
    process: {
      id: string;
      parentId: string | null;
      department: string;
      level: number;
      inheritedRules: Array<{ id: string; fromProcessId: string }>;
    };
  };
  assert.equal(draft.parentId, 'proc-sepa-02');
  assert.equal(draft.department, 'Tech');
  assert.equal(draft.level, 2);
  // Hérite des règles de la racine entreprise PUIS de proc-sepa-02
  assert.ok(draft.inheritedRules.some((r) => r.fromProcessId === SEED_ROOT_PROCESS_ID));
  assert.ok(draft.inheritedRules.some((r) => r.fromProcessId === 'proc-sepa-02'));

  // Le faux LlmClient a bien reçu les règles effectives du parent (racine + proc-sepa-02) dans son prompt
  assert.equal(capturedPrompts.length, 1);
  const userPrompt = capturedPrompts[0]!.user;
  assert.match(userPrompt, /validation à deux niveaux/i);
  assert.match(userPrompt, /revue par un pair documentée/i);

  // Repli sans LLM fonctionne aussi avec parentId
  const { app: noLlmApp } = makeApp();
  const fallbackRes = await noLlmApp.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({
      topic: 'Astreinte infrastructure',
      reportText: '1. Vérifier les alertes.\n2. Consigner les incidents de la garde.',
      sourceKind: 'report',
      parentId: SEED_ROOT_PROCESS_ID,
    }),
  });
  assert.equal(fallbackRes.status, 201);
  const { process: fallbackDraft } = await fallbackRes.json() as {
    process: { parentId: string | null; department: string; level: number; inheritedRules: unknown[] };
  };
  assert.equal(fallbackDraft.parentId, SEED_ROOT_PROCESS_ID);
  assert.equal(fallbackDraft.department, 'Tech');
  assert.equal(fallbackDraft.level, 1);
  assert.ok(fallbackDraft.inheritedRules.length >= 2);
});

test('PUT /internal/org enforces internal auth, validates cycles/unknown managers/duplicates, and supports replace & merge', async () => {
  const { app } = makeApp();

  // Sans token interne → 401
  const unauth = await app.request('/internal/org', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ members: [] }),
  });
  assert.equal(unauth.status, 401);

  const wrongToken = await app.request('/internal/org', {
    method: 'PUT',
    headers: { 'x-internal-token': 'wrong-token', 'content-type': 'application/json' },
    body: JSON.stringify({ members: [] }),
  });
  assert.equal(wrongToken.status, 401);

  const internalHeaders = { 'x-internal-token': TOKEN, 'content-type': 'application/json' };

  // La démo seedée reste le contenu par défaut avant tout import
  const initialOrg = await (await app.request('/org', { headers: authHeaders('alexandre', 'direction') })).json() as {
    members: Array<{ id: string }>;
  };
  assert.equal(initialOrg.members.length, SEED_ORG_MEMBERS.length);

  // Cycle → 400 invalid_org
  const cycleRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({
      members: [
        { id: 'a', name: 'Alice', email: 'alice@acme.fr', role: 'direction', department: 'Direction', managerId: 'b' },
        { id: 'b', name: 'Bob', email: 'bob@acme.fr', role: 'tech', department: 'Tech', managerId: 'a' },
      ],
    }),
  });
  assert.equal(cycleRes.status, 400);
  const cycleBody = await cycleRes.json() as { error: string; reason: string };
  assert.equal(cycleBody.error, 'invalid_org');
  assert.match(cycleBody.reason, /cycle/i);

  // Manager inconnu → 400 invalid_org
  const unknownMgrRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({
      members: [
        { id: 'ceo', name: 'Claire PDG', email: 'ceo@acme.fr', role: 'direction', department: 'Direction' },
        { id: 'eng', name: 'Hugo', email: 'hugo@acme.fr', role: 'tech', department: 'Tech', managerId: 'ghost' },
      ],
    }),
  });
  assert.equal(unknownMgrRes.status, 400);
  const unknownMgrBody = await unknownMgrRes.json() as { error: string; reason: string };
  assert.equal(unknownMgrBody.error, 'invalid_org');
  assert.match(unknownMgrBody.reason, /unknown_manager/i);

  // Doublon d'id → 400 invalid_org
  const dupRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({
      members: [
        { id: 'ceo', name: 'Claire PDG', email: 'ceo@acme.fr', role: 'direction', department: 'Direction' },
        { id: 'ceo', name: 'Doublon', email: 'dup@acme.fr', role: 'tech', department: 'Tech' },
      ],
    }),
  });
  assert.equal(dupRes.status, 400);
  assert.equal(((await dupRes.json()) as { error: string }).error, 'invalid_org');

  // Aucune racine en mode replace → 400 invalid_org
  const noRootRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({ members: [], mode: 'replace' }),
  });
  assert.equal(noRootRes.status, 400);
  assert.equal(((await noRootRes.json()) as { error: string }).error, 'invalid_org');

  // Replace valide → 200 { count } puis GET /org reflète la nouvelle hiérarchie
  const replaceRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({
      members: [
        { id: 'nadia', name: 'Nadia Benali', email: 'nadia@acme.fr', role: 'direction', department: 'Direction' },
        { id: 'julien', name: 'Julien Morel', email: 'julien@acme.fr', role: 'sales', department: 'Ventes', managerId: 'nadia' },
        { id: 'lea', name: 'Léa Girard', email: 'lea@acme.fr', role: 'sales', department: 'Ventes', managerId: 'julien' },
      ],
    }),
  });
  assert.equal(replaceRes.status, 200);
  assert.deepEqual(await replaceRes.json(), { count: 3 });

  // Julien (manager de Léa dans la nouvelle hiérarchie) accède à GET /org et voit la nouvelle structure
  const julienOrgRes = await app.request('/org', { headers: authHeaders('julien', 'sales') });
  assert.equal(julienOrgRes.status, 200);
  const julienOrg = await julienOrgRes.json() as { members: Array<{ id: string; managerId?: string }> };
  assert.deepEqual(julienOrg.members.map((m) => m.id).sort(), ['julien', 'lea', 'nadia']);
  assert.equal(julienOrg.members.find((m) => m.id === 'lea')?.managerId, 'julien');

  // Léa (pas de subordonné) reçoit 403 sur GET /org
  assert.equal((await app.request('/org', { headers: authHeaders('lea', 'sales') })).status, 403);

  // Mode merge : ajoute un membre rattaché à un manager déjà présent
  const mergeRes = await app.request('/internal/org', {
    method: 'PUT',
    headers: internalHeaders,
    body: JSON.stringify({
      mode: 'merge',
      members: [
        { id: 'paul', name: 'Paul Roux', email: 'paul@acme.fr', role: 'sales', department: 'Ventes', managerId: 'julien' },
      ],
    }),
  });
  assert.equal(mergeRes.status, 200);
  assert.deepEqual(await mergeRes.json(), { count: 4 });

  const afterMerge = await (await app.request('/org', { headers: authHeaders('nadia', 'direction') })).json() as {
    members: Array<{ id: string }>;
  };
  assert.deepEqual(afterMerge.members.map((m) => m.id).sort(), ['julien', 'lea', 'nadia', 'paul']);
});
