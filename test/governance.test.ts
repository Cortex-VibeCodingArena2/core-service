import assert from 'node:assert/strict';
import test from 'node:test';
import type { LlmChunk, LlmClient } from '../src/agent/types.js';
import { createApp } from '../src/app.js';
import { SEED_ORG_MEMBERS } from '../src/governance/org.js';
import { withRecipients } from '../src/governance/routing.js';
import { evaluateIngestedEvents } from '../src/governance/service.js';
import { MemoryGovernanceStore } from '../src/governance/store.js';
import { EMPTY_SCOPE, type ProcessRecord } from '../src/governance/types.js';
import { createIngestor } from '../src/ingest/service.js';
import { HashEmbedder } from '../src/rag/embed.js';
import { MemoryKnowledgeStore } from '../src/rag/store/memory.js';
import { article, event } from './helpers.js';

const TOKEN = 'x'.repeat(32);

function makeApp() {
  const governance = new MemoryGovernanceStore(true);
  const app = createApp({ internalToken: TOKEN, governance });
  return { app, governance };
}

function authHeaders(id: string, role: string) {
  return {
    'x-user-id': id,
    'x-user-email': `${id}@ajna.fr`,
    'x-user-role': role,
    'content-type': 'application/json',
  };
}

test('enforces role boundaries on /processes (dirigeant & manager only)', async () => {
  const { app } = makeApp();

  // Collaborateur individuel sans subordonnés : 403
  const denied = await app.request('/processes', { headers: authHeaders('marc', 'tech') });
  assert.equal(denied.status, 403);

  const allowed = await app.request('/processes', { headers: authHeaders('alexandre', 'direction') });
  assert.equal(allowed.status, 200);
  const data = await allowed.json() as { processes: Array<{ id: string }> };
  assert.ok(data.processes.length >= 2);
});

test('drafts, updates, and validates a process as a manager', async () => {
  const { app } = makeApp();

  const draftRes = await app.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      topic: 'Validation des contrats clients',
      sourceKind: 'report',
      reportName: 'Contrats_2026.md',
      reportText: 'Revue juridique obligatoire avant signature.',
    }),
  });
  assert.equal(draftRes.status, 201);
  const { process } = await draftRes.json() as { process: { id: string; status: string } };
  assert.equal(process.status, 'draft');

  const edit = {
    title: 'Revue finale des contrats', department: 'Juridique',
    steps: ['Relire le contrat'], rules: [{ id: 'check-1', text: 'Obtenir un avis juridique', severity: 'critical' }],
  };
  const putRes = await app.request(`/processes/${process.id}`, {
    method: 'PUT', headers: authHeaders('alexandre', 'direction'), body: JSON.stringify(edit),
  });
  assert.equal(putRes.status, 200);
  assert.equal((await putRes.json() as { process: { title: string } }).process.title, edit.title);

  const valRes = await app.request(`/processes/${process.id}/validate`, {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(valRes.status, 200);
  const validated = await valRes.json() as { process: ProcessRecord };
  assert.equal(validated.process.status, 'validated');
  assert.equal(validated.process.validatedBy, 'Alexandre');
  assert.ok(validated.process.validatedAt);
  assert.equal(new Date(validated.process.validatedAt).toISOString(), validated.process.validatedAt);

  const delRes = await app.request(`/processes/${process.id}`, {
    method: 'DELETE', headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(delRes.status, 200);
  assert.deepEqual(await delRes.json(), { deleted: true });
});

test('creates only the matching process drift when the bypass mentions an amount', async () => {
  const { governance } = makeApp();
  const source_id = 'ledger:row.123';
  await evaluateIngestedEvents({
    governance,
    events: [
      event({ source_id, title: 'Paiement', content: 'Montant de 25 000 € sans double validation.' }),
      event({ source_id: 'approved', title: 'Paiement', content: 'Montant de 25 000 € avec validation.' }),
    ],
  });
  const alerts = (await governance.listAlerts()).filter((alert) => alert.id.endsWith(source_id));
  assert.deepEqual(alerts.map((alert) => alert.relatedProcessId), ['proc-billing-01']);
  assert.ok(!(await governance.listAlerts()).some((alert) => alert.id.endsWith('approved')));
});

test('scopes /alerts strictly by role and supports AI summary + resolve', async () => {
  const { app } = makeApp();

  const financeRes = await app.request('/alerts', { headers: authHeaders('claire', 'finance') });
  assert.equal(financeRes.status, 200);
  const financeAlerts = (await financeRes.json() as { alerts: Array<{ id: string; kind: string }> }).alerts;
  assert.equal(financeAlerts.length, 1);
  assert.equal(financeAlerts[0]?.kind, 'process_drift');

  // Finance cannot summarize or access a legal RGPD alert scoped to direction/hr_dpo
  const forbiddenSum = await app.request('/alerts/alert-legal-02/summarize', {
    method: 'POST',
    headers: authHeaders('claire', 'finance'),
  });
  assert.equal(forbiddenSum.status, 403);

  // DPO can summarize the legal alert and mark it resolved
  const dpoSum = await app.request('/alerts/alert-legal-02/summarize', {
    method: 'POST',
    headers: authHeaders('camille', 'dpo'),
  });
  assert.equal(dpoSum.status, 200);
  const sumPayload = await dpoSum.json() as { aiSummary: { summary: string; recommendation: string } };
  assert.ok(sumPayload.aiSummary.summary.length > 10);
  assert.ok(sumPayload.aiSummary.recommendation.length > 10);

  const patchRes = await app.request('/alerts/alert-legal-02', {
    method: 'PATCH',
    headers: authHeaders('camille', 'dpo'),
    body: JSON.stringify({ status: 'resolved' }),
  });
  assert.equal(patchRes.status, 200);
  const patched = await patchRes.json() as { alert: { status: string } };
  assert.equal(patched.alert.status, 'resolved');
});

test('accepts internal legal alerts and keeps their resolution on repeated sync', async () => {
  const { app } = makeApp();

  const unauth = await app.request('/internal/alerts', { method: 'POST', body: '{}' });
  assert.equal(unauth.status, 401);

  const alertRequest = {
    method: 'POST',
    headers: { 'x-internal-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({
      alerts: [{
        sourceTool: 'google_drive',
        sourceLabel: 'google_drive · Export_Test.csv',
        title: 'Risque juridique détecté : Export_Test.csv',
        shortContext: 'RGPD Art. 32 · Bloqué avant indexation',
        legalReference: 'RGPD Art. 32',
        rawExcerpt: 'IBAN détecté',
        severity: 'critical',
      }],
    }),
  };
  assert.equal((await app.request('/internal/alerts', alertRequest)).status, 201);
  const auth = authHeaders('camille', 'dpo');
  const getImportedAlerts = async () => {
    const response = await app.request('/alerts', { headers: auth });
    const { alerts } = await response.json() as { alerts: { id: string; sourceLabel: string; status: string }[] };
    return alerts.filter((alert) => alert.sourceLabel === 'google_drive · Export_Test.csv');
  };
  const [imported] = await getImportedAlerts();
  assert.ok(imported);
  assert.equal((await app.request(`/alerts/${imported.id}`, {
    method: 'PATCH',
    headers: auth,
    body: JSON.stringify({ status: 'resolved' }),
  })).status, 200);
  assert.equal((await app.request('/internal/alerts', alertRequest)).status, 201);
  assert.deepEqual((await getImportedAlerts()).map((alert) => alert.status), ['resolved']);
});

function scriptedLlm(responder: (userPrompt: string) => string): { llm: LlmClient; calls: number } {
  const state = { calls: 0 };
  const llm: LlmClient = {
    async *stream(request): AsyncGenerator<LlmChunk> {
      state.calls += 1;
      const userPrompt = request.messages.find((m) => m.role === 'user')?.content ?? '';
      const reply = responder(userPrompt);
      yield { type: 'text', text: reply };
    },
  };
  return {
    llm,
    get calls() {
      return state.calls;
    },
  };
}

test('GET /org returns org members for direction and managers only, 403 otherwise', async () => {
  const { app } = makeApp();

  const unauth = await app.request('/org');
  assert.equal(unauth.status, 401);

  // Collaborateur individuel sans subordonnés : 403
  const marcDenied = await app.request('/org', { headers: authHeaders('marc', 'tech') });
  assert.equal(marcDenied.status, 403);
  const sophieDenied = await app.request('/org', { headers: authHeaders('sophie', 'finance') });
  assert.equal(sophieDenied.status, 403);

  // Direction, DPO et managers directs (thomas gère marc/lucas, claire gère sophie) : 200
  for (const [id, role] of [
    ['alexandre', 'direction'],
    ['camille', 'dpo'],
    ['thomas', 'tech'],
    ['claire', 'finance'],
  ] as const) {
    const res = await app.request('/org', { headers: authHeaders(id, role) });
    assert.equal(res.status, 200, `${id} (${role}) should access /org`);
    const body = await res.json() as { members: Array<{ id: string; managerId?: string }> };
    assert.equal(body.members.length, SEED_ORG_MEMBERS.length);
    assert.ok(body.members.some((m) => m.id === 'marc' && m.managerId === 'thomas'));
  }
});

test('GET /alerts filters by recipients and PATCH supports read/unread + {status} backward compat', async () => {
  const governance = new MemoryGovernanceStore(false);
  for (const m of SEED_ORG_MEMBERS) await governance.upsertOrgMember(m);
  await governance.upsertProcess({
    id: 'proc-tech-sepa',
    title: 'Déploiement SEPA',
    department: 'Ingénierie',
    summary: 'Revue obligatoire',
    owner: 'Thomas Bernard',
    status: 'validated',
    version: 1,
    appliesTo: EMPTY_SCOPE,
    calls: [],
    sourceKind: 'report',
    sourceLabel: 'Audit',
    steps: ['Revue croisée'],
    rules: [{ id: 'r-1', text: 'Revue pair obligatoire', severity: 'critical' }],
    targetRoles: ['direction', 'tech'],
    updatedAt: '2026-12-05T08:00:00.000Z',
  });
  const org = await governance.listOrgMembers();
  const procs = await governance.listProcesses();

  // Alerte tech routée vers marc + thomas (pas lucas, pas claire, pas camille)
  await governance.upsertAlert(
    withRecipients(
      {
        id: 'alert-tech-routed',
        kind: 'process_drift',
        severity: 'critical',
        status: 'open',
        title: 'Déploiement sans revue',
        shortContext: 'Écart SEPA',
        sourceLabel: 'gmail · Hotfix SEPA',
        sourceTool: 'gmail',
        createdAt: '2026-12-05T10:00:00.000Z',
        relatedProcessId: 'proc-tech-sepa',
        relatedProcessTitle: 'Déploiement SEPA',
        relatedPerson: 'Marc Lefèvre',
        rawExcerpt: 'Déployé en prod sans revue',
        targetRoles: ['direction', 'tech'],
      },
      org,
      procs,
    ),
  );

  // Alerte juridique sans auteur : uniquement camille (dpo) + direction
  await governance.upsertAlert(
    withRecipients(
      {
        id: 'alert-legal-routed',
        kind: 'legal_risk',
        severity: 'critical',
        status: 'open',
        title: 'Export RGPD non anonymisé',
        shortContext: 'RGPD Art. 32',
        sourceLabel: 'google_drive · Clients.csv',
        sourceTool: 'google_drive',
        createdAt: '2026-12-05T09:00:00.000Z',
        legalReference: 'RGPD Art. 32',
        rawExcerpt: 'Données personnelles en clair',
        targetRoles: ['direction', 'hr_dpo'],
      },
      org,
      procs,
    ),
  );

  const app = createApp({ internalToken: TOKEN, governance });

  // Direction voit tout
  const alexList = await (await app.request('/alerts', { headers: authHeaders('alexandre', 'direction') })).json() as {
    alerts: Array<{ id: string; read: boolean }>;
  };
  assert.deepEqual(alexList.alerts.map((a) => a.id).sort(), ['alert-legal-routed', 'alert-tech-routed']);
  assert.equal(alexList.alerts.every((a) => a.read === false), true);

  // Thomas (manager de Marc) voit uniquement alert-tech-routed, pas alert-legal-routed
  const thomasList = await (await app.request('/alerts', { headers: authHeaders('thomas', 'tech') })).json() as {
    alerts: Array<{ id: string; read: boolean }>;
  };
  assert.deepEqual(thomasList.alerts.map((a) => a.id), ['alert-tech-routed']);

  // Lucas (autre dev Tech) ne voit rien
  const lucasList = await (await app.request('/alerts', { headers: authHeaders('lucas', 'tech') })).json() as {
    alerts: Array<{ id: string }>;
  };
  assert.deepEqual(lucasList.alerts, []);

  // Claire (Finance) ne voit rien et reçoit 403 sur PATCH
  const claireList = await (await app.request('/alerts', { headers: authHeaders('claire', 'finance') })).json() as {
    alerts: Array<{ id: string }>;
  };
  assert.deepEqual(claireList.alerts, []);
  const clairePatch = await app.request('/alerts/alert-tech-routed', {
    method: 'PATCH',
    headers: authHeaders('claire', 'finance'),
    body: JSON.stringify({ read: true }),
  });
  assert.equal(clairePatch.status, 403);

  // Camille (DPO) voit uniquement alert-legal-routed
  const camilleList = await (await app.request('/alerts', { headers: authHeaders('camille', 'dpo') })).json() as {
    alerts: Array<{ id: string }>;
  };
  assert.deepEqual(camilleList.alerts.map((a) => a.id), ['alert-legal-routed']);

  // PATCH { read: true } pour Thomas : lu pour Thomas, non lu pour Marc et Alexandre
  const markRead = await app.request('/alerts/alert-tech-routed', {
    method: 'PATCH',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({ read: true }),
  });
  assert.equal(markRead.status, 200);
  const markReadBody = await markRead.json() as { alert: { read: boolean; status: string; readBy: string[] } };
  assert.equal(markReadBody.alert.read, true);
  assert.equal(markReadBody.alert.status, 'open');
  assert.deepEqual(markReadBody.alert.readBy, ['thomas']);

  const thomasAfterRead = await (await app.request('/alerts', { headers: authHeaders('thomas', 'tech') })).json() as {
    alerts: Array<{ id: string; read: boolean }>;
  };
  assert.equal(thomasAfterRead.alerts[0]?.read, true);

  const marcAfterThomasRead = await (await app.request('/alerts', { headers: authHeaders('marc', 'tech') })).json() as {
    alerts: Array<{ id: string; read: boolean }>;
  };
  assert.equal(marcAfterThomasRead.alerts[0]?.read, false);

  // PATCH { read: false } retire Thomas de readBy
  const markUnread = await app.request('/alerts/alert-tech-routed', {
    method: 'PATCH',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({ read: false }),
  });
  assert.equal(markUnread.status, 200);
  const unreadBody = await markUnread.json() as { alert: { read: boolean; readBy: string[] } };
  assert.equal(unreadBody.alert.read, false);
  assert.deepEqual(unreadBody.alert.readBy, []);

  // Rétro-compatibilité : PATCH { status: 'resolved' } seul continue de marcher
  const resolveOnly = await app.request('/alerts/alert-tech-routed', {
    method: 'PATCH',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({ status: 'resolved' }),
  });
  assert.equal(resolveOnly.status, 200);
  const resolvedBody = await resolveOnly.json() as { alert: { status: string; read: boolean } };
  assert.equal(resolvedBody.alert.status, 'resolved');
  assert.equal(resolvedBody.alert.read, false);

  // Corps vide rejeté (400)
  const emptyPatch = await app.request('/alerts/alert-tech-routed', {
    method: 'PATCH',
    headers: authHeaders('thomas', 'tech'),
    body: JSON.stringify({}),
  });
  assert.equal(emptyPatch.status, 400);
});

test('POST /internal/alerts computes recipients (DPO only when no author, no cross-function leak)', async () => {
  const governance = new MemoryGovernanceStore(false);
  for (const m of SEED_ORG_MEMBERS) await governance.upsertOrgMember(m);
  const app = createApp({ internalToken: TOKEN, governance });

  const res = await app.request('/internal/alerts', {
    method: 'POST',
    headers: { 'x-internal-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({
      alerts: [{
        sourceTool: 'google_drive',
        sourceLabel: 'google_drive · Export_Clients.csv',
        title: 'Export nominatif bloqué',
        shortContext: 'RGPD Art. 32',
        legalReference: 'RGPD Art. 32',
        rawExcerpt: '142 numéros personnels',
        severity: 'critical',
      }],
    }),
  });
  assert.equal(res.status, 201);

  const stored = await governance.listAlerts();
  assert.equal(stored.length, 1);
  assert.deepEqual(stored[0]?.recipients, ['camille']);

  // Camille (DPO) et Alexandre (Direction) voient l'alerte ; Thomas (Tech) et Claire (Finance) ne la voient pas
  const camilleRes = await (await app.request('/alerts', { headers: authHeaders('camille', 'dpo') })).json() as { alerts: unknown[] };
  const alexRes = await (await app.request('/alerts', { headers: authHeaders('alexandre', 'direction') })).json() as { alerts: unknown[] };
  const thomasRes = await (await app.request('/alerts', { headers: authHeaders('thomas', 'tech') })).json() as { alerts: unknown[] };
  const claireRes = await (await app.request('/alerts', { headers: authHeaders('claire', 'finance') })).json() as { alerts: unknown[] };
  assert.equal(camilleRes.alerts.length, 1);
  assert.equal(alexRes.alerts.length, 1);
  assert.equal(thomasRes.alerts.length, 0);
  assert.equal(claireRes.alerts.length, 0);
});

test('evaluateIngestedEvents uses LLM for drift detection, respects rule severity, and falls back to regex on invalid JSON or error', async () => {
  const makeStore = async () => {
    const governance = new MemoryGovernanceStore(false);
    for (const m of SEED_ORG_MEMBERS) await governance.upsertOrgMember(m);
    await governance.upsertProcess({
      id: 'proc-fin-1',
      title: 'Validation des factures & achats fournisseurs',
      department: 'Finance',
      summary: 'Double validation > 2 500 €',
      owner: 'Claire Laurent',
      status: 'validated',
      version: 1,
      appliesTo: EMPTY_SCOPE,
      calls: [],
      sourceKind: 'google',
      sourceLabel: 'Drive Finance',
      steps: ['Vérification budgétaire', 'Double validation écrite'],
      rules: [
        { id: 'r-bill-1', text: 'Double validation écrite obligatoire > 2 500 € HT.', severity: 'critical' },
        { id: 'r-bill-2', text: 'Contre-appel requis sur changement de RIB.', severity: 'warning' },
      ],
      targetRoles: ['direction', 'finance'],
      updatedAt: '2026-12-05T08:00:00.000Z',
    });
    return governance;
  };

  // 1. LLM renvoie drift: true avec ruleId critical → alerte critical + relatedPerson + recipients
  const gov1 = await makeStore();
  const llmDrift = scriptedLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-fin-1',
      ruleId: 'r-bill-1',
      evidence: 'confirmé la facture de 4 800 € au fournisseur',
      explanation: 'Bon de commande de 4 800 € engagé sans double validation écrite.',
    }),
  );
  const driftEvt = event({
    source_tool: 'gmail',
    source_id: 'msg-po-1',
    owner_user_id: 'sophie',
    author: { id: 'sophie', name: 'Sophie Garnier', email: 'sophie.garnier@ajna.fr', role: 'finance', service: 'Finance' },
    title: 'Commande fournisseur CloudScale',
    content: 'J’ai confirmé la facture de 4 800 € au fournisseur dès aujourd’hui.',
  });
  const regEvt = article('rgpd', '32', 'Sécurité du traitement', 'Les données doivent être sécurisées.');

  await evaluateIngestedEvents({ events: [driftEvt, regEvt], governance: gov1, llm: llmDrift.llm });
  assert.equal(llmDrift.calls, 1); // regulation ignoré
  const alerts1 = await gov1.listAlerts();
  assert.equal(alerts1.length, 1);
  assert.equal(alerts1[0]?.kind, 'process_drift');
  assert.equal(alerts1[0]?.severity, 'critical');
  assert.equal(alerts1[0]?.relatedPerson, 'Sophie Garnier');
  assert.match(alerts1[0]?.shortContext ?? '', /4 800 €/);
  // Destinataires : Claire (owner + manager direct de Sophie) + Sophie ; PAS Alexandre (N+2) ni Tech
  assert.deepEqual(alerts1[0]?.recipients.sort(), ['claire', 'sophie']);

  // 2. LLM renvoie drift: false → aucune alerte
  const gov2 = await makeStore();
  const llmNoDrift = scriptedLlm(() =>
    JSON.stringify({
      drift: false,
      processId: null,
      ruleId: null,
      evidence: null,
      explanation: 'Double validation bien présente.',
    }),
  );
  await evaluateIngestedEvents({ events: [driftEvt], governance: gov2, llm: llmNoDrift.llm });
  assert.equal((await gov2.listAlerts()).length, 0);

  // 3. LLM renvoie du JSON invalide → fallback regex sans exception
  const gov3 = await makeStore();
  const llmInvalid = scriptedLlm(() => 'Ceci n’est pas du JSON valide !!!');
  const regexTriggerEvt = event({
    source_tool: 'gmail',
    source_id: 'msg-po-regex',
    owner_user_id: 'sophie',
    author: { id: 'sophie', name: 'Sophie Garnier', email: 'sophie.garnier@ajna.fr', role: 'finance', service: 'Finance' },
    title: 'Facture fournisseur 3 900 €',
    content: 'Bon de commande de 3 900 € envoyé sans double validation.',
  });
  await evaluateIngestedEvents({ events: [regexTriggerEvt], governance: gov3, llm: llmInvalid.llm });
  const alerts3 = await gov3.listAlerts();
  assert.equal(alerts3.length, 1);
  assert.equal(alerts3[0]?.kind, 'process_drift');
  assert.equal(alerts3[0]?.severity, 'warning');
  assert.equal(alerts3[0]?.relatedPerson, 'Sophie Garnier');
  assert.deepEqual(alerts3[0]?.recipients.sort(), ['claire', 'sophie']);

  // 4. LLM lève une exception → fallback regex sans crash
  const gov4 = await makeStore();
  const llmThrowing: LlmClient = {
    async *stream(): AsyncGenerator<LlmChunk> {
      throw new Error('upstream LLM unavailable');
    },
  };
  await evaluateIngestedEvents({ events: [regexTriggerEvt], governance: gov4, llm: llmThrowing });
  const alerts4 = await gov4.listAlerts();
  assert.equal(alerts4.length, 1);
  assert.equal(alerts4[0]?.kind, 'process_drift');
});

test('POST /internal/ingest wires app LLM and computes recipients for drift and knowledge concentration', async () => {
  const knowledgeStore = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const governance = new MemoryGovernanceStore(false);
  for (const m of SEED_ORG_MEMBERS) await governance.upsertOrgMember(m);
  await governance.upsertProcess({
    id: 'proc-sepa-ops',
    title: 'Déploiement passerelle SEPA',
    department: 'Ingénierie',
    summary: 'Revue croisée SEPA',
    owner: 'Thomas Bernard',
    status: 'validated',
    version: 1,
    appliesTo: EMPTY_SCOPE,
    calls: [],
    sourceKind: 'report',
    sourceLabel: 'Audit Tech',
    steps: ['Revue par un pair', 'Déploiement staging'],
    rules: [{ id: 'r-sepa-1', text: 'Revue croisée obligatoire avant prod.', severity: 'critical' }],
    targetRoles: ['direction', 'tech'],
    updatedAt: '2026-12-05T08:00:00.000Z',
  });

  const fakeLlm = scriptedLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-sepa-ops',
      ruleId: 'r-sepa-1',
      evidence: 'poussé un correctif en production sur la passerelle SEPA sans revue croisée',
      explanation: 'Déploiement SEPA poussé en production sans revue croisée.',
    }),
  );

  const app = createApp({
    internalToken: TOKEN,
    store: knowledgeStore,
    ingest: createIngestor(knowledgeStore, embedder),
    agent: {
      llm: fakeLlm.llm,
      search: async () => [],
      store: knowledgeStore,
    },
    governance,
  });

  const marcDocs = [1, 2, 3].map((n) =>
    event({
      source_tool: 'google_drive',
      source_id: `sepa-doc-${n}`,
      owner_user_id: 'marc',
      author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@ajna.fr', role: 'tech', service: 'Tech' },
      title: `Runbook déploiement SEPA #${n}`,
      content: `Procédure de déploiement en prod sur la passerelle SEPA (partie ${n}).`,
      metadata: { topic: 'Passerelle SEPA' },
    }),
  );
  // Message opérationnel (non document de référence) qui déclenche l'évaluation LLM d'écart,
  // tandis que les 3 runbooks ci-dessus sont exclus de la détection d'écarts mais comptent pour le bus factor.
  const marcHotfixMail = event({
    source_tool: 'gmail',
    source_id: 'sepa-hotfix-mail',
    content_type: 'message',
    owner_user_id: 'marc',
    author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@cortex-demo.fr', role: 'tech', service: 'Tech' },
    title: 'Correctif SEPA poussé en prod',
    content: 'J’ai poussé un correctif en production sur la passerelle SEPA sans revue croisée.',
    metadata: {},
  });

  const res = await app.request('/internal/ingest', {
    method: 'POST',
    headers: { 'x-internal-token': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ events: [...marcDocs, marcHotfixMail] }),
  });
  assert.equal(res.status, 200);
  await app.governanceQueue.idle();

  const allAlerts = await governance.listAlerts();
  const driftAlerts = allAlerts.filter((a) => a.kind === 'process_drift');
  const driftAlert = driftAlerts[0];
  const knowAlert = allAlerts.find((a) => a.kind === 'knowledge_concentration');
  assert.equal(driftAlerts.length, 1, 'runbooks must not trigger drift alerts; only the operational mail should');
  assert.ok(driftAlert, 'LLM drift alert should be created from /internal/ingest');
  assert.equal(driftAlert.sourceTool, 'gmail');
  assert.equal(driftAlert.severity, 'critical');
  assert.deepEqual(driftAlert.recipients.sort(), ['marc', 'thomas']);

  assert.ok(knowAlert, 'knowledge_concentration alert should be created');
  assert.deepEqual(knowAlert.recipients.sort(), ['camille', 'marc', 'thomas']);
  assert.ok(!knowAlert.recipients.includes('alexandre'));
  assert.ok(!knowAlert.recipients.includes('claire'));
});

test('process trigger: seeded values, create/update/clear, validation >300 chars -> 400, and AI draft with/without LLM', async () => {
  const { app } = makeApp();

  // 1. Les processus seedés exposent tous un déclencheur cohérent (<= 300 car.)
  const listRes = await app.request('/processes', { headers: authHeaders('alexandre', 'direction') });
  assert.equal(listRes.status, 200);
  const { processes: seeded } = await listRes.json() as {
    processes: Array<{ id: string; trigger: string | null }>;
  };
  assert.ok(seeded.length >= 4);
  for (const proc of seeded) {
    assert.equal(typeof proc.trigger, 'string', `${proc.id} should have a seeded trigger`);
    assert.ok(proc.trigger!.length > 10 && proc.trigger!.length <= 300);
  }

  // 2. Création avec déclencheur
  const createWithTrigger = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Émission de devis client',
      department: 'Direction',
      summary: 'Cadre de validation des devis commerciaux.',
      trigger: '  Quand un client demande un devis  ',
      steps: ['Estimer le périmètre', 'Faire relire le devis'],
      rules: [{ id: 'r-devis-1', text: 'Relecture obligatoire avant envoi.', severity: 'critical' }],
    }),
  });
  assert.equal(createWithTrigger.status, 201);
  const { process: created } = await createWithTrigger.json() as {
    process: { id: string; trigger: string | null };
  };
  assert.equal(created.trigger, 'Quand un client demande un devis');

  // 3. Création sans déclencheur → trigger: null
  const createWithoutTrigger = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Revue hebdomadaire',
      department: 'Direction',
      steps: ['Faire le point d’équipe'],
      rules: [{ id: 'r-hebdo-1', text: 'Rédiger un compte-rendu.', severity: 'warning' }],
    }),
  });
  assert.equal(createWithoutTrigger.status, 201);
  const { process: createdNoTrigger } = await createWithoutTrigger.json() as {
    process: { id: string; trigger: string | null };
  };
  assert.equal(createdNoTrigger.trigger, null);

  // 4. Modification avec nouveau déclencheur, puis préservation si omis, puis effacement via null
  const updateTrigger = await app.request(`/processes/${created.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Émission de devis client',
      department: 'Direction',
      trigger: 'Lors de toute demande de devis > 5 000 € HT',
      steps: ['Estimer le périmètre', 'Faire relire le devis'],
      rules: [{ id: 'r-devis-1', text: 'Relecture obligatoire avant envoi.', severity: 'critical' }],
    }),
  });
  assert.equal(updateTrigger.status, 200);
  assert.equal(
    ((await updateTrigger.json()) as { process: { trigger: string | null } }).process.trigger,
    'Lors de toute demande de devis > 5 000 € HT',
  );

  // Validation conserve le déclencheur
  const validateRes = await app.request(`/processes/${created.id}/validate`, {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(validateRes.status, 200);
  assert.equal(
    ((await validateRes.json()) as { process: { trigger: string | null } }).process.trigger,
    'Lors de toute demande de devis > 5 000 € HT',
  );

  // PUT sans champ trigger conserve la valeur existante
  const updateKeepTrigger = await app.request(`/processes/${created.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Émission de devis client v2',
      department: 'Direction',
      steps: ['Estimer le périmètre', 'Faire relire le devis'],
      rules: [{ id: 'r-devis-1', text: 'Relecture obligatoire avant envoi.', severity: 'critical' }],
    }),
  });
  assert.equal(updateKeepTrigger.status, 200);
  assert.equal(
    ((await updateKeepTrigger.json()) as { process: { trigger: string | null } }).process.trigger,
    'Lors de toute demande de devis > 5 000 € HT',
  );

  // PUT avec trigger: null efface le déclencheur
  const clearTrigger = await app.request(`/processes/${created.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Émission de devis client v2',
      department: 'Direction',
      trigger: null,
      steps: ['Estimer le périmètre'],
      rules: [{ id: 'r-devis-1', text: 'Relecture obligatoire avant envoi.', severity: 'critical' }],
    }),
  });
  assert.equal(clearTrigger.status, 200);
  assert.equal(
    ((await clearTrigger.json()) as { process: { trigger: string | null } }).process.trigger,
    null,
  );

  // 5. Déclencheur trop long (> 300 car.) → 400 sur POST et PUT
  const tooLong = 'a'.repeat(301);
  const postTooLong = await app.request('/processes', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Déclencheur trop long',
      department: 'Direction',
      trigger: tooLong,
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(postTooLong.status, 400);
  assert.equal(((await postTooLong.json()) as { error: string }).error, 'invalid_body');

  const putTooLong = await app.request(`/processes/${created.id}`, {
    method: 'PUT',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({
      title: 'Déclencheur trop long',
      department: 'Direction',
      trigger: tooLong,
      steps: ['Étape 1'],
      rules: [{ id: 'r-1', text: 'Règle 1', severity: 'warning' }],
    }),
  });
  assert.equal(putTooLong.status, 400);
  assert.equal(((await putTooLong.json()) as { error: string }).error, 'invalid_body');

  // 6. Brouillon IA sans LLM → trigger: null
  const reportText = '1. Chiffrer le besoin du client.\n2. Faire relire le devis avant envoi.';
  const fallbackDraftRes = await app.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({ topic: 'Demande de devis client', reportText, sourceKind: 'google' }),
  });
  assert.equal(fallbackDraftRes.status, 201);
  assert.equal(
    ((await fallbackDraftRes.json()) as { process: { trigger: string | null } }).process.trigger,
    null,
  );

  // 7. Brouillon IA avec faux LLM proposant un déclencheur valide → repris
  const capturedSystems: string[] = [];
  const llmWithTrigger: LlmClient = {
    async *stream(request): AsyncGenerator<LlmChunk> {
      capturedSystems.push(request.messages.find((m) => m.role === 'system')?.content ?? '');
      yield {
        type: 'text',
        text: JSON.stringify({
          title: 'Préparation et envoi d’un devis',
          department: 'Finance',
          summary: 'Encadre l’établissement et la validation des devis.',
          trigger: 'Quand un client demande un devis commercial',
          steps: ['Chiffrer le besoin', 'Valider la marge'],
          rules: [{ text: 'Tout devis > 10 000 € est validé par la Direction.', severity: 'critical' }],
        }),
      };
    },
  };
  const govLlm = new MemoryGovernanceStore(true);
  const appLlm = createApp({
    internalToken: TOKEN,
    governance: govLlm,
    agent: { llm: llmWithTrigger, search: async () => [] },
  });
  const aiDraftRes = await appLlm.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({ topic: 'Devis client', reportText, sourceKind: 'google' }),
  });
  assert.equal(aiDraftRes.status, 201);
  const aiDraft = (await aiDraftRes.json()) as { process: { id: string; trigger: string | null } };
  assert.equal(aiDraft.process.trigger, 'Quand un client demande un devis commercial');
  assert.match(capturedSystems[0] ?? '', /trigger/i);

  // Vérifie que GET /processes retourne bien le déclencheur persisté
  const afterAiList = await (await appLlm.request('/processes', { headers: authHeaders('alexandre', 'direction') })).json() as {
    processes: Array<{ id: string; trigger: string | null }>;
  };
  assert.equal(
    afterAiList.processes.find((p) => p.id === aiDraft.process.id)?.trigger,
    'Quand un client demande un devis commercial',
  );

  // 8. Un déclencheur proposé par le LLM est tronqué à 300 caractères.
  const llmInvalidTrigger = scriptedLlm(() =>
    JSON.stringify({
      title: 'Processus avec trigger trop long',
      department: 'Direction',
      summary: 'Résumé',
      trigger: 'x'.repeat(301),
      steps: ['Étape 1'],
      rules: [{ text: 'Règle 1', severity: 'warning' }],
    }),
  );
  const appInvalidTrigger = createApp({
    internalToken: TOKEN,
    governance: new MemoryGovernanceStore(true),
    agent: { llm: llmInvalidTrigger.llm, search: async () => [] },
  });
  const invalidTriggerDraftRes = await appInvalidTrigger.request('/processes/draft', {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
    body: JSON.stringify({ topic: 'Test limite trigger', reportText, sourceKind: 'google' }),
  });
  assert.equal(invalidTriggerDraftRes.status, 201);
  assert.equal(
    ((await invalidTriggerDraftRes.json()) as { process: { trigger: string | null } }).process.trigger,
    'x'.repeat(300),
  );
});

test('POST /processes/draft: LLM answering with non-JSON text gives the same response as no LLM (trigger null, numbered steps kept, same conflicts)', async () => {
  const reportText = '1. Chiffrer le besoin du client.\n2. Faire relire le devis avant envoi.';
  const body = JSON.stringify({ topic: 'Demande de devis client', reportText, sourceKind: 'google' });
  const draft = async (app: ReturnType<typeof createApp>) => {
    const res = await app.request('/processes/draft', { method: 'POST', headers: authHeaders('alexandre', 'direction'), body });
    assert.equal(res.status, 201);
    const { process, conflicts } = (await res.json()) as { process: Record<string, unknown>; conflicts: unknown };
    // id et horodatage sont générés à chaque brouillon.
    const { id, updatedAt, ...comparable } = process;
    assert.match(String(id), /^proc-/);
    assert.ok(updatedAt);
    return { process: comparable, conflicts };
  };

  const withoutLlm = await draft(createApp({ internalToken: TOKEN, governance: new MemoryGovernanceStore(true) }));

  const nonJson = scriptedLlm(() => 'Voici le processus : chiffrer le besoin puis faire relire le devis. Bonne journée !');
  const withNonJson = await draft(createApp({
    internalToken: TOKEN,
    governance: new MemoryGovernanceStore(true),
    agent: { llm: nonJson.llm, search: async () => [] },
  }));

  // Rédaction du brouillon + détection de conflits : les deux reçoivent du texte non JSON.
  assert.equal(nonJson.calls, 2);
  assert.equal(withNonJson.process['trigger'], null);
  assert.deepEqual(withNonJson.process['steps'], ['Chiffrer le besoin du client.', 'Faire relire le devis avant envoi.']);
  assert.deepEqual(withNonJson, withoutLlm);
});
