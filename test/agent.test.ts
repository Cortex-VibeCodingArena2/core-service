import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { SECTION_ORDER, assembleContext, buildSections, type ContextInput } from '../src/agent/context.js';
import { fakeSearchKnowledge } from '../src/agent/fake-rag.js';
import { createFakeLlm } from '../src/agent/fake-llm.js';
import { runAgent, type AgentEvent } from '../src/agent/loop.js';
import { DEMO_PROFILES } from '../src/agent/profiles.js';
import { SourceRegistry, runTool } from '../src/agent/tools.js';
import type { LlmChunk, LlmClient, LlmRequest } from '../src/agent/types.js';
import { answerCacheSize, clearAnswerCache, normalizeQuestion, onDocumentsChanged } from '../src/cache/answers.js';
import { getCostInsights, resetStats } from '../src/cache/stats.js';
import { SKILLS } from '../src/skills/index.js';

const thomas = DEMO_PROFILES['thomas']!;
const claire = DEMO_PROFILES['claire']!;
const camille = DEMO_PROFILES['camille']!;
const user = { id: thomas.id, email: thomas.email, domain: thomas.domain, role: thomas.role };

const baseInput = (over: Partial<ContextInput> = {}): ContextInput => ({
  loadedSkills: [{ name: 'conformite', content: 'CONTENU-SKILL' }],
  profile: thomas,
  passages: [{ id: 'S1', documentKey: 'legal:cnil:recrutement-cv', title: 'Fiche CNIL', url: null, excerpt: 'EXTRAIT-PASSAGE', score: 1, contentType: 'regulation', author: null, timestamp: '2026-12-01T00:00:00.000Z', metadata: {} }],
  history: [{ role: 'user', content: 'QUESTION-AVANT' }, { role: 'assistant', content: 'REPONSE-AVANT' }],
  userMessage: 'QUESTION-COURANTE',
  ...over,
});

async function collect(events: AsyncIterable<AgentEvent>) {
  const all: AgentEvent[] = [];
  for await (const event of events) all.push(event);
  const done = all.at(-1);
  assert.equal(done?.type, 'done');
  return { all, done: done as Extract<AgentEvent, { type: 'done' }>, text: all.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('') };
}

describe('contexte', () => {
  it('range les sections dans l\'ordre du README', () => {
    assert.deepEqual(buildSections(baseInput()).map((s) => s.id), [...SECTION_ORDER]);
  });

  it('place le préfixe stable en tête, puis profil, passages, historique et question', () => {
    const { messages, stablePrefix } = assembleContext(baseInput());
    const system = messages[0]!;
    assert.equal(system.role, 'system');
    assert.ok(system.content.startsWith(stablePrefix));
    const order = ['Tu es Cortex', 'Skills disponibles', 'CONTENU-SKILL', thomas.name, 'EXTRAIT-PASSAGE'].map((marker) => system.content.indexOf(marker));
    assert.ok(order.every((pos) => pos >= 0), 'tous les blocs sont présents');
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'blocs 1 à 5 dans l\'ordre');
    assert.deepEqual(messages.slice(1).map((m) => m.content), ['QUESTION-AVANT', 'REPONSE-AVANT', 'QUESTION-COURANTE']);
  });

  it('garde le même préfixe et la même clé de cache quand seuls l\'utilisateur et la question changent', () => {
    const a = assembleContext(baseInput());
    const b = assembleContext(baseInput({ profile: camille, userMessage: 'autre', passages: [], history: [] }));
    assert.equal(a.stablePrefix, b.stablePrefix);
    assert.equal(a.promptCacheKey, b.promptCacheKey);
    assert.ok(!a.stablePrefix.includes(thomas.email), 'aucune donnée utilisateur dans le préfixe');
  });

  it('résume l\'historique au-delà du seuil', () => {
    const history = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' as const : 'user' as const, content: `message ${i}` }));
    const { messages } = assembleContext(baseInput({ history }));
    assert.equal(messages.length, 1 + 6 + 1);
    assert.ok(messages[0]!.content.includes('Résumé des échanges plus anciens'));
  });
});

describe('load_skill', () => {
  const ctx = () => ({ user, search: fakeSearchKnowledge, sources: new SourceRegistry(), loadedSkills: new Set<string>() });

  it('charge chacun des 7 SKILL.md, qui exigent de citer les sources', async () => {
    assert.equal(SKILLS.length, 7);
    for (const skill of SKILLS) {
      const c = ctx();
      const result = await runTool('load_skill', JSON.stringify({ name: skill.name }), c);
      assert.ok(result.content.startsWith(`# Skill ${skill.name}`), skill.name);
      assert.match(result.content, /\[S\d*n?\]|\[Sn\]/, `${skill.name} mentionne le format de citation`);
      assert.ok(c.loadedSkills.has(skill.name));
    }
  });

  it('refuse un skill inconnu et ne recharge pas un skill déjà chargé', async () => {
    const c = ctx();
    assert.match((await runTool('load_skill', '{"name":"pirate"}', c)).content, /Skill inconnu/);
    await runTool('load_skill', '{"name":"tresorier"}', c);
    assert.match((await runTool('load_skill', '{"name":"tresorier"}', c)).content, /déjà chargé/);
  });
});

describe('search_processes', () => {
  const ctx = () => ({ user, search: fakeSearchKnowledge, sources: new SourceRegistry(), loadedSkills: new Set<string>() });

  it('transmet la requête normalisée et renvoie la fiche du processus', async () => {
    const queries: string[] = [];
    const result = await runTool('search_processes', '{"query":"  Comment préparer un devis ?  "}', {
      ...ctx(),
      processes: async (query) => {
        queries.push(query);
        return '## Préparation des devis\n1. Chiffrer la prestation.';
      },
    });
    assert.deepEqual(queries, ['Comment préparer un devis ?']);
    assert.equal(result.content, '## Préparation des devis\n1. Chiffrer la prestation.');
  });

  it('signale une requête vide ou un catalogue indisponible', async () => {
    assert.match((await runTool('search_processes', '{"query":" "}', ctx())).content, /paramètre query manquant/);
    assert.match((await runTool('search_processes', '{"query":"devis"}', ctx())).content, /Aucun processus enregistré/);
  });
});

describe('faux RAG à 2 corpus et droits par rôle', () => {
  it('applique le filtre de droits sur la trésorerie : Claire voit, Thomas bloqué', async () => {
    const asThomas = await fakeSearchKnowledge({ query: 'trésorerie projection seuil 184 250', user, k: 20, filters: { corpus: 'internal' } });
    assert.ok(!asThomas.some((p) => p.documentKey === 'google:google_drive:doc-tresorerie-t1'), 'doc trésorerie invisible pour tech');
    const asClaire = await fakeSearchKnowledge({ query: 'trésorerie projection seuil 184 250', user: claire, k: 20, filters: { corpus: 'internal' } });
    assert.ok(asClaire.some((p) => p.documentKey === 'google:google_drive:doc-tresorerie-t1'));
  });

  it('sépare le corpus juridique (public) du corpus interne', async () => {
    const legalHits = await fakeSearchKnowledge({ query: 'Combien de temps on garde les CV ?', user, filters: { corpus: 'legal' } });
    assert.ok(legalHits.some((p) => p.documentKey === 'legal:cnil:recrutement-cv'));
    assert.ok(legalHits.every((p) => p.contentType === 'regulation'));
  });
});

describe('cache de réponses', () => {
  beforeEach(() => { clearAnswerCache(); resetStats(); });

  it('normalise casse, accents, ponctuation et mots vides', () => {
    assert.equal(normalizeQuestion('Combien de temps on garde les CV ?'), normalizeQuestion('combien  temps garde CV'));
    assert.equal(normalizeQuestion('Échéance RGPD !'), 'echeance rgpd');
  });

  it('sert la question reposée depuis le cache, puis l\'invalide quand un document cité change', async () => {
    const llm = createFakeLlm();
    const ask = (message: string, profile = thomas) => collect(runAgent({ message, history: [], skills: [], profile, llm, search: fakeSearchKnowledge }));

    const first = await ask('Combien de temps on garde les CV ?');
    assert.equal(first.done.cached, false);
    assert.ok(first.done.sources.length > 0);
    assert.match(first.text, /\[S\d+\]/);
    assert.deepEqual(first.done.skills, ['conformite']);

    const second = await ask('Durée de conservation des CV ?');
    assert.equal(second.done.cached, false, 'reformulation différente : pas de faux positif');
    const third = await ask('Combien de temps on garde les CV !');
    assert.equal(third.done.cached, true);
    assert.equal(third.text, first.done.answer);

    const otherRole = await ask('Combien de temps on garde les CV ?', camille);
    assert.equal(otherRole.done.cached, false, 'autre rôle : autre entrée');

    const insights = getCostInsights();
    assert.equal(insights.requests.answeredFromCache, 1);
    assert.ok(insights.tokens.savedByAnswerCache > 0);

    const size = answerCacheSize();
    await onDocumentsChanged(['google:drive:sans-rapport']);
    assert.equal(answerCacheSize(), size);
    await onDocumentsChanged([first.done.sources[0]!.documentKey]);
    assert.ok(answerCacheSize() < size);
    const fourth = await ask('Combien de temps on garde les CV ?');
    assert.equal(fourth.done.cached, false);
  });
});

describe('boucle', () => {
  beforeEach(() => { clearAnswerCache(); resetStats(); });

  it('exécute search_legal et search_internal puis s\'arrête sur une réponse', async () => {
    const requests: LlmRequest[] = [];
    const script: LlmChunk[][] = [
      [{ type: 'tool_calls', calls: [{ id: 'c1', type: 'function', function: { name: 'search_legal', arguments: '{"query":"article 33 RGPD violation","law":"RGPD"}' } }] }, { type: 'usage', usage: { promptTokens: 100, completionTokens: 5, cachedTokens: 64 } }],
      [{ type: 'text', text: 'Notifier sous 72 h ' }, { type: 'text', text: '[S2].' }, { type: 'usage', usage: { promptTokens: 200, completionTokens: 9, cachedTokens: 128 } }],
    ];
    const llm: LlmClient = { async *stream(request) { requests.push(structuredClone({ ...request, signal: undefined })); yield* script[requests.length - 1]!; } };
    const { done, all } = await collect(runAgent({ message: 'Quel délai pour une violation ?', history: [], skills: [], profile: thomas, llm, search: fakeSearchKnowledge }));
    assert.equal(requests.length, 2);
    assert.ok(all.some((e) => e.type === 'tool' && e.name === 'search_legal'));
    const toolMessage = requests[1]!.messages.at(-1)!;
    assert.equal(toolMessage.role, 'tool');
    assert.equal(requests[0]!.promptCacheKey, requests[1]!.promptCacheKey);
    assert.deepEqual({ p: done.usage.promptTokens, c: done.usage.cachedTokens, n: done.usage.llmCalls }, { p: 300, c: 192, n: 2 });
    assert.equal(getCostInsights().tokens.servedByPromptCache, 192);
  });
});

describe('sources', () => {
  const passage = (key: string) => ({
    documentKey: key, title: key, url: null, excerpt: 'texte', score: 1, contentType: 'doc', author: null,
    timestamp: '2026-12-01T00:00:00.000Z', metadata: {},
  });

  it('une réponse sans citation ne renvoie aucune source', () => {
    const registry = new SourceRegistry();
    registry.add([passage('a'), passage('b')]);
    assert.deepEqual(registry.cited('Rien trouvé dans les documents accessibles.'), []);
    assert.deepEqual(registry.cited('Voir [S2].').map((p) => p.documentKey), ['b']);
  });
});

describe('routage juridique', () => {
  it('charge le skill conformite pour une question RGPD, même sans appel load_skill', async () => {
    const events: AgentEvent[] = [];
    for await (const e of runAgent({
      message: "Que s'est-il passé sur l'export RGPD ?", history: [{ role: 'user', content: 'Bonjour' }, { role: 'assistant', content: 'Bonjour !' }],
      skills: [], profile: DEMO_PROFILES['thomas']!, llm: createFakeLlm(), search: fakeSearchKnowledge,
    })) events.push(e);
    const done = events.find((e) => e.type === 'done');
    assert.ok(done && done.type === 'done' && done.skills.includes('conformite'));
  });
});
