import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryGovernanceStore, SEED_PROCESSES } from '../src/governance/store.js';
import type { ProcessRecord, ProcessVersion } from '../src/governance/types.js';

function makeVersion(process: ProcessRecord, version: number): ProcessVersion {
  return {
    processId: process.id,
    version,
    snapshot: { ...structuredClone(process), version },
    validatedAt: '2026-12-06T15:00:00.000Z',
    validatedBy: 'Alexandre Moreau',
  };
}

test('liste les versions par numéro décroissant et renvoie la plus haute par processus', async () => {
  const store = new MemoryGovernanceStore();
  const processes = await store.listProcesses();
  const [first, second] = processes;
  assert.ok(first && second);
  const firstVersion = makeVersion(first, 1);
  const nextVersion = makeVersion(first, 2);
  const otherVersion = makeVersion(second, 1);

  await store.saveProcessVersion(firstVersion);
  await store.saveProcessVersion(nextVersion);
  await store.saveProcessVersion(otherVersion);

  assert.deepEqual(await store.listProcessVersions(first.id), [nextVersion, firstVersion]);
  const latest = await store.latestProcessVersions();
  assert.equal(latest.length, 2);
  assert.deepEqual(new Map(latest.map((entry) => [entry.processId, entry])), new Map([
    [first.id, nextVersion],
    [second.id, otherVersion],
  ]));
});

test('remplace une version de même numéro et supprime les versions du processus effacé', async () => {
  const store = new MemoryGovernanceStore();
  const [first, second] = SEED_PROCESSES;
  assert.ok(first && second);
  const firstVersion = makeVersion(first, 1);
  const replacement = { ...firstVersion, validatedBy: 'Camille Petit' };
  const otherVersion = makeVersion(second, 1);

  await store.saveProcessVersion(firstVersion);
  assert.deepEqual(await store.saveProcessVersion(replacement), replacement);
  await store.saveProcessVersion(otherVersion);
  assert.deepEqual(await store.listProcessVersions(first.id), [replacement]);

  assert.equal(await store.deleteProcess(first.id), true);
  assert.deepEqual(await store.listProcessVersions(first.id), []);
  assert.deepEqual(await store.latestProcessVersions(), [otherVersion]);
});

test('isole le contenu des versions à la sauvegarde et à la lecture', async () => {
  const store = new MemoryGovernanceStore();
  const [process] = SEED_PROCESSES;
  assert.ok(process);
  const version = makeVersion(process, 1);
  const expected = structuredClone(version);

  const saved = await store.saveProcessVersion(version);
  version.snapshot.appliesTo.keywords.push('modification en entrée');
  saved.snapshot.appliesTo.keywords.push('modification du résultat');

  const [listed] = await store.listProcessVersions(process.id);
  const [latest] = await store.latestProcessVersions();
  assert.deepEqual(listed, expected);
  assert.deepEqual(latest, expected);
  listed.snapshot.calls.push('autre-processus');
  latest.snapshot.steps.length = 0;
  assert.deepEqual(await store.listProcessVersions(process.id), [expected]);
});
