import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { MemoryGovernanceStore } from '../src/governance/store.js';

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
