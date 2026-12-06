import assert from 'node:assert/strict';
import test from 'node:test';
import type { LlmClient } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import type { ProcessWithHierarchy } from '../src/governance/hierarchy.js';
import { lookupProcesses, referenceProcesses, type ProcessConflict } from '../src/governance/processes.js';
import { selectCandidateProcesses } from '../src/governance/service.js';
import { MemoryGovernanceStore } from '../src/governance/store.js';
import { EMPTY_SCOPE, type ProcessRecord, type ProcessVersion } from '../src/governance/types.js';
import { event, TOKEN } from './helpers.js';

const direction = { 'x-user-id': 'alexandre', 'x-user-role': 'direction' };
const reportText = 'Compte rendu de la réunion.\n1. Recenser les demandes.\nContexte de la réunion.\n2. Faire relire la synthèse.';
const processInput = { title: 'Revue des demandes', department: 'Opérations', steps: ['Recenser les demandes'] };

function makeApp(llm?: LlmClient) {
  const governance = new MemoryGovernanceStore(false);
  const app = createApp({
    internalToken: TOKEN,
    governance,
    ...(llm ? { agent: { llm, search: async () => [] } } : {}),
  });
  const request = (path: string, method = 'GET', body?: object) => app.request(path, {
    method,
    headers: body ? { ...direction, 'content-type': 'application/json' } : direction,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const create = async (input: Partial<ProcessRecord> = {}) => {
    const res = await request('/processes', 'POST', { ...processInput, ...input });
    assert.equal(res.status, 201);
    return await res.json() as { process: ProcessWithHierarchy; conflicts: ProcessConflict[] };
  };
  const validate = async (id: string) => {
    const res = await request(`/processes/${id}/validate`, 'POST');
    assert.equal(res.status, 200);
    return (await res.json() as { process: ProcessWithHierarchy }).process;
  };
  return { app, governance, request, create, validate };
}

function scriptedLlm(reply: object): LlmClient {
  return {
    async *stream() {
      yield { type: 'text', text: JSON.stringify(reply) };
    },
  };
}

test('normalizes generated Markdown and validates a draft with an existing long rule', async () => {
  const { request, governance, validate } = makeApp(scriptedLlm({
    title: '**Rejets SEPA**',
    steps: ['1. **Décision** :', '- Si le statut est terminal : rapprocher la notification.', '- Sinon : attendre.'],
    rules: [{ text: 'Ne **jamais** rejouer sans accord.', severity: 'critical' }],
  }));
  const response = await request('/processes/draft', 'POST', { reportText });
  assert.equal(response.status, 201);
  const { process } = await response.json() as { process: ProcessRecord };
  assert.equal(process.title, 'Rejets SEPA');
  assert.deepEqual(process.steps, ['Décision : Si le statut est terminal : rapprocher la notification. Sinon : attendre.']);
  assert.equal(process.rules[0]?.text, 'Ne jamais rejouer sans accord.');
  const rules = [{ id: 'legacy-rule', severity: 'critical' as const, text: 'Vérifier le dossier avant transmission. '.repeat(16).trim() }];
  const legacy = { ...process, rules };
  await governance.upsertProcess(legacy);
  const saved = await request('/processes/' + process.id, 'PUT', { ...legacy, title: 'Rejets SEPA corrigé' });
  assert.equal(saved.status, 200);
  assert.deepEqual((await validate(process.id)).rules, rules);
});

test('converts only complete HTTP(S) Markdown links in drafts', async () => {
  const { request } = makeApp(scriptedLlm({
    summary: '[Guide](https://example.test/guide) et [Wiki](http://[::1]/wiki).',
    steps: ['Conserver [cette note] et [lien incomplet](https://example.test', 'Ignorer [un chemin](/wiki).'],
  }));
  const response = await request('/processes/draft', 'POST', { reportText });
  assert.equal(response.status, 201);
  const { process } = await response.json() as { process: ProcessRecord };
  assert.equal(process.summary, 'Guide (https://example.test/guide) et Wiki (http://[::1]/wiki).');
  assert.deepEqual(process.steps, ['Conserver [cette note] et [lien incomplet](https://example.test', 'Ignorer [un chemin](/wiki).']);
});

test('extrait les étapes numérotées d’un texte fourni sans LLM', async () => {
  const { request } = makeApp();
  for (const body of [{ topic: 'Demandes' }, { reportText: 'Trop court' }]) {
    const invalid = await request('/processes/draft', 'POST', body);
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'invalid_body' });
  }

  const res = await request('/processes/draft', 'POST', { reportText });
  assert.equal(res.status, 201);
  const { process, conflicts } = await res.json() as { process: ProcessRecord; conflicts: ProcessConflict[] };
  assert.equal(process.status, 'draft');
  assert.equal(process.version, 0);
  assert.deepEqual(process.steps, ['Recenser les demandes.', 'Faire relire la synthèse.']);
  assert.deepEqual(conflicts, []);
});

test('conserve le périmètre et le signal du brouillon généré et filtre les appels inventés', async () => {
  const scope = { description: 'Traitement des réclamations', keywords: ['réclamation'], sources: ['gmail'] };
  const rule = { text: 'Confirmer la réception.', severity: 'warning', signal: 'Courriel de confirmation' };
  const { request, create, validate } = makeApp(scriptedLlm({
    title: 'Traitement des réclamations',
    department: 'Service client',
    summary: 'Suivre chaque réclamation.',
    trigger: 'Réception d’une réclamation',
    steps: ['Enregistrer la réclamation', 'Envoyer une confirmation'],
    rules: [rule],
    appliesTo: scope,
    calls: ['archivage', 'processus-invente'],
  }));
  await create({ id: 'archivage', title: 'Archivage des dossiers' });
  await validate('archivage');

  const res = await request('/processes/draft', 'POST', {
    reportText: 'À réception d’une réclamation, l’enregistrer puis confirmer sa réception par courriel.',
    sourceDocumentKey: 'google:google_drive:reclamations',
  });
  assert.equal(res.status, 201);
  const { process, conflicts } = await res.json() as { process: ProcessRecord; conflicts: ProcessConflict[] };
  assert.equal(process.title, 'Traitement des réclamations');
  assert.equal(process.status, 'draft');
  assert.equal(process.version, 0);
  assert.equal(process.sourceDocumentKey, 'google:google_drive:reclamations');
  assert.deepEqual(process.appliesTo, scope);
  assert.deepEqual(process.calls, ['archivage']);
  assert.deepEqual(process.rules.map(({ text, severity, signal }) => ({ text, severity, signal })), [rule]);
  assert.deepEqual(conflicts, []);
});

test('accepte un dépôt Markdown et rejette un exécutable ou un document vide', async () => {
  const { app } = makeApp();
  const upload = (file: File) => {
    const body = new FormData();
    body.set('file', file);
    return app.request('/processes/draft/upload', { method: 'POST', headers: direction, body });
  };
  const res = await upload(new File(['# Accueil\n\n1. Préparer le dossier.\n2. Confirmer le rendez-vous.'], 'accueil.md'));
  assert.equal(res.status, 201);
  const { process, conflicts } = await res.json() as { process: ProcessRecord; conflicts: ProcessConflict[] };
  assert.equal(process.title, 'accueil');
  assert.equal(process.status, 'draft');
  assert.deepEqual(process.steps, ['Préparer le dossier.', 'Confirmer le rendez-vous.']);
  assert.deepEqual(conflicts, []);

  for (const file of [new File(['MZ'], 'rapport.exe'), new File([], 'vide.md')]) {
    const invalid = await upload(file);
    assert.equal(invalid.status, 415);
    assert.equal((await invalid.json() as { error: string }).error, 'unsupported_document');
  }
});

test('valide une seule fois un brouillon et enregistre sa première version', async () => {
  const { create, request, validate } = makeApp();
  const { process: draft, conflicts } = await create({ id: 'demandes', status: 'validated' });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.version, 0);
  assert.equal(draft.sourceKind, 'manual');
  assert.deepEqual(draft.rules, []);
  assert.deepEqual(draft.appliesTo, EMPTY_SCOPE);
  assert.deepEqual(draft.calls, []);
  assert.deepEqual(conflicts, []);
  const duplicate = await request('/processes', 'POST', { ...processInput, id: draft.id });
  assert.equal(duplicate.status, 409);
  assert.deepEqual(await duplicate.json(), { error: 'already_exists' });

  const validated = await validate(draft.id);
  assert.equal(validated.status, 'validated');
  assert.equal(validated.version, 1);
  assert.ok(validated.validatedAt);
  assert.equal(new Date(validated.validatedAt).toISOString(), validated.validatedAt);

  const again = await request(`/processes/${draft.id}/validate`, 'POST');
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: 'not_proposed' });
  const history = await request(`/processes/${draft.id}/versions`);
  assert.equal(history.status, 200);
  const { versions } = await history.json() as { versions: ProcessVersion[] };
  assert.equal(versions.length, 1);
  const [version] = versions;
  assert.ok(version);
  assert.equal(version.processId, draft.id);
  assert.equal(version.version, 1);
  assert.equal(version.validatedAt, validated.validatedAt);
  assert.equal(version.validatedBy, validated.validatedBy);
  assert.equal(version.snapshot.status, 'validated');
  assert.deepEqual(version.snapshot.steps, draft.steps);
});

test('sert la version validée pendant une révision, la restaure au rejet puis valide la version suivante', async () => {
  const { create, governance, request, validate } = makeApp();
  const { process: draft } = await create();
  const original = await validate(draft.id);
  const path = `/processes/${draft.id}`;
  const revised = { ...processInput, title: 'Suivi des demandes', steps: ['Classer les demandes'], status: 'validated' };

  const edit = await request(path, 'PUT', revised);
  assert.equal(edit.status, 200);
  const { process: proposed, conflicts } = await edit.json() as { process: ProcessRecord; conflicts: ProcessConflict[] };
  assert.equal(proposed.status, 'draft');
  assert.equal(proposed.version, 1);
  assert.equal(proposed.title, revised.title);
  assert.deepEqual(conflicts, []);
  const refs = referenceProcesses(await governance.listProcesses(), await governance.latestProcessVersions());
  assert.deepEqual(refs.map(({ title, steps }) => ({ title, steps })), [{ title: original.title, steps: original.steps }]);

  const reject = await request(`${path}/reject`, 'POST', { reason: 'Préciser le classement.' });
  assert.equal(reject.status, 200);
  const { process: restored, restoredVersion } = await reject.json() as { process: ProcessRecord; restoredVersion: number };
  assert.equal(restoredVersion, 1);
  assert.equal(restored.status, 'validated');
  assert.equal(restored.version, 1);
  assert.equal(restored.title, original.title);
  assert.deepEqual(restored.steps, original.steps);
  assert.deepEqual((await governance.getProcess(draft.id))?.steps, original.steps);

  assert.equal((await request(path, 'PUT', revised)).status, 200);
  const second = await validate(draft.id);
  assert.equal(second.version, 2);
  assert.deepEqual(second.steps, revised.steps);
  const history = await request(`${path}/versions`);
  assert.equal(history.status, 200);
  const { versions } = await history.json() as { versions: ProcessVersion[] };
  assert.deepEqual(versions.map((v) => [v.version, v.snapshot.steps]), [[2, revised.steps], [1, original.steps]]);
});

test('rejette un processus jamais validé et retourne 503 pour un affinage sans LLM', async () => {
  const { create, request } = makeApp();
  const { process: draft } = await create();
  const path = `/processes/${draft.id}`;
  const reason = 'La procédure doit préciser les responsabilités.';
  const reject = await request(`${path}/reject`, 'POST', { reason });
  assert.equal(reject.status, 200);
  const { process } = await reject.json() as { process: ProcessRecord };
  assert.equal(process.status, 'rejected');
  assert.equal(process.version, 0);
  assert.equal(process.rejectionReason, reason);
  assert.equal(process.rejectedBy, 'Alexandre');
  assert.ok(process.rejectedAt);
  assert.equal(new Date(process.rejectedAt).toISOString(), process.rejectedAt);
  const again = await request(`${path}/reject`, 'POST');
  assert.equal(again.status, 409);
  assert.deepEqual(await again.json(), { error: 'not_proposed' });

  const refine = await request(`${path}/refine`, 'POST', { instruction: 'Précise qui traite les demandes.' });
  assert.equal(refine.status, 503);
  assert.deepEqual(await refine.json(), { error: 'llm_unavailable' });
});

test('affine un processus validé en conservant l’identifiant de la règle et en décrivant la modification', async () => {
  const revisedRule = { id: 'relire', text: 'Faire relire la synthèse par le responsable.', severity: 'critical' };
  const changes = ['Précise qui relit la synthèse.'];
  const { create, request, validate } = makeApp(scriptedLlm({ rules: [revisedRule], changes }));
  const { process: draft } = await create({
    rules: [{ id: 'relire', text: 'Faire relire la synthèse.', severity: 'critical' }],
  });
  await validate(draft.id);

  const res = await request(`/processes/${draft.id}/refine`, 'POST', { instruction: 'Précise qui relit la synthèse.' });
  assert.equal(res.status, 200);
  const result = await res.json() as { process: ProcessRecord; changes: string[]; conflicts: ProcessConflict[] };
  assert.equal(result.process.id, draft.id);
  assert.equal(result.process.status, 'draft');
  assert.equal(result.process.version, 1);
  assert.deepEqual(result.process.rules, [revisedRule]);
  assert.deepEqual(result.changes, changes);
  assert.deepEqual(result.conflicts, []);
});

test('signale les recoupements de périmètre sans LLM et exclut le parent', async () => {
  const { create, request, validate } = makeApp();
  const appliesTo = { ...EMPTY_SCOPE, keywords: ['facturation', 'fournisseur'] };
  await create({ id: 'comptabilite', title: 'Contrôle des paiements', appliesTo });
  await validate('comptabilite');
  await create({ id: 'achats', title: 'Revue des commandes', appliesTo });
  await validate('achats');

  const { process: third, conflicts } = await create({ title: 'Enregistrement des pièces', appliesTo });
  assert.deepEqual(conflicts.map((c) => c.processId).sort(), ['achats', 'comptabilite']);
  assert.ok(conflicts.every((c) => c.kind === 'overlap'));
  const listed = await request(`/processes/${third.id}/conflicts`);
  assert.equal(listed.status, 200);
  assert.deepEqual(await listed.json(), { conflicts });

  const { conflicts: childConflicts } = await create({ parentId: 'achats', title: 'Contrôle des livraisons', appliesTo });
  assert.deepEqual(childConflicts.map(({ processId, kind }) => ({ processId, kind })), [
    { processId: 'comptabilite', kind: 'overlap' },
  ]);
});

test('refuse un appel inconnu et nettoie les appels après suppression', async () => {
  const { create, governance, request } = makeApp();
  const invalid = await request('/processes', 'POST', { ...processInput, calls: ['inconnu'] });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'unknown_called_process' });

  await create({ id: 'archivage', title: 'Archivage des dossiers' });
  await create({ id: 'inventaire', title: 'Inventaire des dossiers' });
  const { process: caller } = await create({ calls: ['archivage', 'inventaire'] });
  assert.deepEqual(caller.calls, ['archivage', 'inventaire']);
  const deleted = await request('/processes/archivage', 'DELETE');
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deleted.json(), { deleted: true });
  assert.equal(await governance.getProcess('archivage'), null);
  assert.deepEqual((await governance.getProcess(caller.id))?.calls, ['inventaire']);
});

test('ne rétablit pas au rejet un appel vers un processus supprimé depuis la validation', async () => {
  const { create, validate, governance, request } = makeApp();
  await create({ id: 'archivage', title: 'Archivage des dossiers' });
  const { process: caller } = await create({ calls: ['archivage'] });
  await validate(caller.id);
  const revised = await request(`/processes/${caller.id}`, 'PUT', { ...processInput, summary: 'Révision en cours' });
  assert.equal(revised.status, 200);
  assert.equal((await request('/processes/archivage', 'DELETE')).status, 200);

  const rejected = await request(`/processes/${caller.id}/reject`, 'POST', {});
  assert.equal(rejected.status, 200);
  const body = await rejected.json() as { process: ProcessWithHierarchy; restoredVersion: number };
  assert.equal(body.restoredVersion, 1);
  assert.deepEqual(body.process.calls, []);
  assert.deepEqual((await governance.getProcess(caller.id))?.calls, []);
});

test('retrouve la fiche validée avec ses étapes et sa règle héritée', async () => {
  const { create, governance, validate } = makeApp();
  const { process: parent } = await create({
    title: 'Politique commerciale',
    rules: [{ id: 'accord', text: 'Obtenir un accord écrit.', severity: 'critical' }],
  });
  await validate(parent.id);
  const { process: child } = await create({
    parentId: parent.id,
    title: 'Émission des devis',
    steps: ['Chiffrer la prestation', 'Envoyer le devis'],
  });
  await validate(child.id);
  await create({ title: 'Devis expérimental' });

  const result = await lookupProcesses(governance, 'Comment établir un devis ?');
  assert.match(result, /^## Émission des devis /);
  assert.match(result, /^1\. Chiffrer la prestation\n2\. Envoyer le devis$/m);
  assert.match(result, /Obtenir un accord écrit\. \(héritée de « Politique commerciale »\)/);
  assert.doesNotMatch(result, /Devis expérimental/);
  assert.match(await lookupProcesses(governance, 'Observation des comètes'), /^Aucun processus validé/);
});

test('présélectionne le processus par mot-clé uniquement pour la source autorisée', async () => {
  const { create, governance, validate } = makeApp();
  const { process: draft } = await create({
    appliesTo: { ...EMPTY_SCOPE, keywords: ['inventaire'], sources: ['google_drive'] },
  });
  await validate(draft.id);
  const refs = await governance.listProcesses();
  const item = event({ title: 'Inventaire', content: 'Résultats trimestriels.' });

  assert.deepEqual(selectCandidateProcesses({ ...item, source_tool: 'gmail' }, refs), []);
  assert.deepEqual(selectCandidateProcesses({ ...item, source_tool: 'google_drive' }, refs).map((p) => p.id), [draft.id]);
});
