import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { getCostInsights } from '../cache/stats.js';
import type { KnowledgeStore } from '../rag/types.js';
import { createFakeChallenger } from './challenger.js';
import { demoDpoContact } from '../demo-data.js';
import { DEMO_PAGE } from './demo-page.js';
import { FAKE_PASSAGES } from './fake-rag-data.js';
import { runAgent } from './loop.js';
import { resolveProfile } from './profiles.js';
import type { ChallengerClient, LlmClient, SearchKnowledge } from './types.js';

export type AgentDeps = {
  llm: LlmClient;
  search: SearchKnowledge;
  challenger?: ChallengerClient;
  store?: KnowledgeStore;
};

const turn = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) });

const chatBody = z.object({
  messages: z.array(turn).min(1).max(60).optional(),
  message: z.string().trim().min(1).max(4_000).optional(),
  skills: z.array(z.string().max(40)).max(10).default([]),
}).refine((b) => b.messages !== undefined || b.message !== undefined, 'messages ou message requis');

const challengeBody = z.object({
  text: z.string().trim().min(1).max(8_000),
  question: z.string().trim().max(4_000).optional(),
});

const deduplicateBody = z.object({
  title: z.string().trim().min(1).max(500),
  description: z.string().trim().max(4_000).optional(),
});

const USER_ID = /^[A-Za-z0-9._@-]{1,128}$/;
const TREASURY_ROLES = new Set(['direction', 'finance']);

function identityOf(c: { req: { header: (name: string) => string | undefined } }) {
  const userId = c.req.header('x-user-id');
  if (!userId || !USER_ID.test(userId)) return null;
  return resolveProfile(userId, c.req.header('x-user-email'), c.req.header('x-user-role'));
}

export function agentRoutes(deps: AgentDeps) {
  const app = new Hono();
  const challenger = deps.challenger ?? createFakeChallenger();

  app.post('/chat', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) }), async (c) => {
    // Identité posée par la gateway : on lui fait confiance car le core n'est pas exposé publiquement.
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const parsed = chatBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues.map((i) => i.message) }, 400);

    const body = parsed.data;
    const all = body.messages ?? [];
    const last = all.at(-1);
    const message = body.message ?? (last?.role === 'user' ? last.content.trim() : '');
    if (!message) return c.json({ error: 'invalid_body', issues: ['le dernier message doit venir de l\'utilisateur'] }, 400);
    const history = body.message !== undefined ? all : all.slice(0, -1);
    const user = { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role };

    c.header('Cache-Control', 'no-store');
    return streamSSE(c, async (stream) => {
      const abort = new AbortController();
      stream.onAbort(() => abort.abort());
      try {
        for await (const event of runAgent({ message, history, skills: body.skills, profile, llm: deps.llm, search: deps.search, signal: abort.signal })) {
          if (event.type === 'delta') await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: event.text }) });
          else if (event.type === 'tool') await stream.writeSSE({ event: 'tool', data: JSON.stringify({ name: event.name, summary: event.summary }) });
          else {
            const [internalPassages, legalPassages] = await Promise.all([
              deps.search({ query: message, user, k: 4, filters: { corpus: 'internal' } }),
              deps.search({ query: message, user, k: 4, filters: { corpus: 'legal' } }),
            ]);
            const challenge = await challenger.verify({
              question: message,
              answer: event.answer,
              sources: event.sources,
              internalPassages,
              legalPassages,
              signal: abort.signal,
            });
            await stream.writeSSE({ event: 'challenge', data: JSON.stringify(challenge) });
            await stream.writeSSE({
              event: 'done',
              data: JSON.stringify({ sources: event.sources, skills: event.skills, cached: event.cached, usage: event.usage, challenge }),
            });
          }
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        console.error('Agent failed:', error instanceof Error ? error.message : 'unknown error');
        await stream.writeSSE({ event: 'error', data: JSON.stringify({ error: 'agent_failed' }) });
      }
    });
  });

  app.post('/challenge', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) }), async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const parsed = challengeBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const user = { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role };
    const [internalPassages, legalPassages] = await Promise.all([
      deps.search({ query: parsed.data.text, user, k: 5, filters: { corpus: 'internal' } }),
      deps.search({ query: parsed.data.text, user, k: 5, filters: { corpus: 'legal' } }),
    ]);
    const verdict = await challenger.verify({
      question: parsed.data.question ?? parsed.data.text,
      answer: parsed.data.text,
      sources: [...internalPassages, ...legalPassages].slice(0, 4).map((p, i) => ({
        id: `S${i + 1}`, documentKey: p.documentKey, title: p.title, contentType: p.contentType,
      })),
      internalPassages,
      legalPassages,
    });
    return c.json(verdict);
  });

  app.get('/insights/costs', (c) => c.json(getCostInsights()));

  app.get('/insights/treasury', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    if (!TREASURY_ROLES.has(profile.role)) return c.json({ error: 'forbidden', reason: 'treasury_restricted' }, 403);
    const user = { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role };
    const passages = await deps.search({ query: 'trésorerie disponible projection seuil dérive cloud', user, k: 5, filters: { corpus: 'internal' } });
    const meta = passages.find((p) => typeof p.metadata['treasury_available_eur'] === 'number')?.metadata;
    const availableEur = Number(meta?.['treasury_available_eur'] ?? 184250);
    const projectionFebEur = Number(meta?.['treasury_projection_feb_eur'] ?? 162400);
    const thresholdEur = Number(meta?.['treasury_threshold_eur'] ?? 150000);
    const cloudDriftPct = Number(meta?.['cloud_drift_pct'] ?? 12);
    return c.json({
      currency: 'EUR',
      availableEur,
      projectionFebEur,
      thresholdEur,
      marginEur: projectionFebEur - thresholdEur,
      cloudDriftPct,
      sources: passages.map((p) => ({ documentKey: p.documentKey, title: p.title, url: p.url })),
    });
  });

  app.get('/insights/bus-factor', async (c) => {
    const docs = deps.store?.listDocuments ? await deps.store.listDocuments({ corpus: 'internal' }) : [];
    const items = docs.length > 0
      ? docs.map((d) => ({ author: d.authorEmail ?? d.authorName ?? 'inconnu', topic: String(d.metadata['topic'] ?? d.metadata['domain_area'] ?? d.title ?? 'Général'), busPct: d.metadata['bus_factor_pct'] }))
      : FAKE_PASSAGES.filter((p) => p.contentType !== 'regulation').map((p) => ({
          author: p.author ?? 'inconnu',
          topic: String(p.metadata['topic'] ?? p.metadata['domain_area'] ?? p.title ?? 'Général'),
          busPct: p.metadata['bus_factor_pct'],
        }));
    const byTopic = new Map<string, Map<string, number>>();
    for (const item of items) {
      const authors = byTopic.get(item.topic) ?? new Map<string, number>();
      authors.set(item.author, (authors.get(item.author) ?? 0) + 1);
      byTopic.set(item.topic, authors);
    }
    const nodes = [...byTopic.entries()].map(([topic, authors]) => {
      const total = [...authors.values()].reduce((s, n) => s + n, 0);
      const [topAuthor, topCount] = [...authors.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['inconnu', 0];
      const explicitPct = items.find((i) => i.topic === topic && typeof i.busPct === 'number')?.busPct;
      const concentrationPct = typeof explicitPct === 'number' ? explicitPct : Math.round((topCount / Math.max(total, 1)) * 100);
      return {
        topic,
        owner: topAuthor,
        concentrationPct,
        documents: total,
        status: concentrationPct >= 80 ? 'red' : concentrationPct >= 50 ? 'amber' : 'green',
      };
    });
    return c.json({ nodes });
  });

  app.post('/insights/deduplicate', bodyLimit({ maxSize: 32 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) }), async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const parsed = deduplicateBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body' }, 400);
    const user = { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role };
    const query = [parsed.data.title, parsed.data.description].filter(Boolean).join(' ');
    const hits = await deps.search({ query, user, k: 5, filters: { corpus: 'internal' } });
    const candidates = hits.map((hit, index) => ({
      documentKey: hit.documentKey,
      ticketId: typeof hit.metadata['ticket_id'] === 'string' ? hit.metadata['ticket_id'] : null,
      title: hit.title,
      url: hit.url,
      similarityPct: Math.max(60, Math.min(98, Math.round(94 - index * 7))),
    }));
    return c.json({ hasDuplicate: candidates.length > 0, candidates });
  });

  app.get('/insights/compliance', async (c) => {
    const profile = identityOf(c);
    if (!profile) return c.json({ error: 'unauthenticated' }, 401);
    const user = { id: profile.id, email: profile.email, domain: profile.domain, role: profile.role };
    const legal = await deps.search({ query: 'RGPD CNIL AI Act Code du travail', user, k: 8, filters: { corpus: 'legal' } });
    return c.json({
      dpo: demoDpoContact(),
      legalDocuments: legal.map((p) => ({ documentKey: p.documentKey, title: p.title, url: p.url, metadata: p.metadata })),
    });
  });

  // Page de démo locale : jamais en production (le core n'est joignable que via la gateway).
  if (process.env['NODE_ENV'] !== 'production') {
    app.get('/demo', (c) => {
      c.header('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      return c.html(DEMO_PAGE);
    });
  }
  return app;
}
