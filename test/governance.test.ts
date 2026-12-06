import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { MemoryGovernanceStore } from '../src/governance/store.js';
import { draftProcessFromContext } from '../src/governance/service.js';

test('cleans generated process fields and groups branches in a single model call', async () => {
  let calls = 0;
  const draft = await draftProcessFromContext({
    topic: 'Rejets SEPA',
    sourceKind: 'report',
    reportText: 'Rapprocher les notifications terminales. Attendre une mise à jour en cas de statut intermédiaire.',
    owner: 'Alexandre',
    user: { id: 'alexandre', email: 'alexandre@cortex-demo.fr', domain: 'cortex-demo.fr', role: 'direction' },
    llm: {
      async *stream() {
        calls += 1;
        yield { type: 'text', text: JSON.stringify({
          title: '**Rejets SEPA**',
          steps: [
            '1. **Collecte** : Vérifier la référence TECH-042.',
            '2. **Analyse du statut** :',
            '  - Si le statut est **terminal** : rapprocher la notification.',
            '  - Si le statut est **intermédiaire** : attendre.',
            '3. **Contrôle** : Consigner le résultat.',
          ],
          rules: [{ text: 'Ne **jamais** rejouer sans accord.', severity: 'critical' }],
        }) };
      },
    },
  });
  assert.equal(calls, 1);
  assert.equal(draft.title, 'Rejets SEPA');
  assert.deepEqual(draft.steps, [
    'Collecte : Vérifier la référence TECH-042.',
    'Analyse du statut : Si le statut est terminal : rapprocher la notification. Si le statut est intermédiaire : attendre.',
    'Contrôle : Consigner le résultat.',
  ]);
  assert.equal(draft.rules[0]?.text, 'Ne jamais rejouer sans accord.');
});

const TOKEN = 'x'.repeat(32);

function makeApp() {
  const governance = new MemoryGovernanceStore(true);
  const app = createApp({ internalToken: TOKEN, governance });
  return { app, governance };
}

function authHeaders(id: string, role: string) {
  return {
    'x-user-id': id,
    'x-user-email': `${id}@cortex-demo.fr`,
    'x-user-role': role,
    'content-type': 'application/json',
  };
}

test('cleans existing Markdown drafts on read and preserves validated processes', async () => {
  const { app, governance } = makeApp();
  const [base] = await governance.listProcesses();
  assert.ok(base);
  const steps = ['1. **Décision** :', '- Attendre la mise à jour.'];
  await governance.upsertProcess({ ...base, id: 'legacy-draft', status: 'draft', steps });
  await governance.upsertProcess({ ...base, id: 'legacy-validated', status: 'validated', steps });

  const response = await app.request('/processes', { headers: authHeaders('alexandre', 'direction') });
  assert.equal(response.status, 200);
  const { processes } = await response.json() as { processes: Array<{ id: string; steps: string[] }> };
  assert.deepEqual(processes.find(({ id }) => id === 'legacy-draft')?.steps, ['Décision : Attendre la mise à jour.']);
  assert.deepEqual(processes.find(({ id }) => id === 'legacy-validated')?.steps, steps);
});

test('saves and validates generated content already stored above edit limits', async () => {
  const { app, governance } = makeApp();
  const [base] = await governance.listProcesses();
  assert.ok(base);
  const headers = authHeaders('alexandre', 'direction');
  const ruleText = 'Vérifier le dossier avant transmission. '.repeat(16).trim();
  const draft = {
    ...base,
    id: 'long-generated-draft',
    status: 'draft' as const,
    rules: [{ id: 'rule-long', severity: 'warning' as const, text: ruleText }],
  };
  await governance.upsertProcess(draft);
  const url = '/processes/' + draft.id;
  const invalid = await app.request(url, {
    method: 'PUT', headers,
    body: JSON.stringify({ ...draft, rules: [{ ...draft.rules[0], text: ruleText + ' Nouveau.' }] }),
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'invalid_body', reason: 'Champs à corriger : rules.0.text.' });

  const saved = await app.request(url, {
    method: 'PUT', headers, body: JSON.stringify({ ...draft, title: 'Titre corrigé' }),
  });
  assert.equal(saved.status, 200);
  const validated = await app.request(url + '/validate', { method: 'POST', headers });
  assert.equal(validated.status, 200);
  const stored = await governance.getProcess(draft.id);
  assert.equal(stored?.status, 'validated');
  assert.equal(stored?.title, 'Titre corrigé');
  assert.equal(stored?.rules[0]?.text, ruleText);
});

test('enforces role boundaries on /processes (dirigeant & manager only)', async () => {
  const { app } = makeApp();

  const denied = await app.request('/processes', { headers: authHeaders('thomas', 'tech') });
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

  const valRes = await app.request(`/processes/${process.id}/validate`, {
    method: 'POST',
    headers: authHeaders('alexandre', 'direction'),
  });
  assert.equal(valRes.status, 200);
  const validated = await valRes.json() as { process: { status: string; validatedBy: string } };
  assert.equal(validated.process.status, 'validated');
  assert.equal(validated.process.validatedBy, 'Alexandre');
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
