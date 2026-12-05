import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { getCostInsights } from '../cache/stats.js';
import { DEMO_PAGE } from './demo-page.js';
import { runAgent } from './loop.js';
import { resolveProfile } from './profiles.js';
import type { LlmClient, SearchKnowledge } from './types.js';

export type AgentDeps = { llm: LlmClient; search: SearchKnowledge };

const turn = z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) });

// Le front envoie toute la conversation (`messages`, la dernière est la question) et les skills
// renvoyés par l'événement `done` du tour précédent. `message` seul est accepté pour les essais curl.
const chatBody = z.object({
  messages: z.array(turn).min(1).max(60).optional(),
  message: z.string().trim().min(1).max(4_000).optional(),
  skills: z.array(z.string().max(40)).max(10).default([]),
}).refine((b) => b.messages !== undefined || b.message !== undefined, 'messages ou message requis');

const USER_ID = /^[A-Za-z0-9._@-]{1,128}$/;

export function agentRoutes(deps: AgentDeps) {
  const app = new Hono();

  app.post('/chat', bodyLimit({ maxSize: 256 * 1024, onError: (c) => c.json({ error: 'request_too_large' }, 413) }), async (c) => {
    // Identité posée par la gateway : on lui fait confiance car le core n'est pas exposé publiquement.
    const userId = c.req.header('x-user-id');
    if (!userId || !USER_ID.test(userId)) return c.json({ error: 'unauthenticated' }, 401);
    const parsed = chatBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues.map((i) => i.message) }, 400);

    const body = parsed.data;
    const all = body.messages ?? [];
    const last = all.at(-1);
    const message = body.message ?? (last?.role === 'user' ? last.content.trim() : '');
    if (!message) return c.json({ error: 'invalid_body', issues: ['le dernier message doit venir de l\'utilisateur'] }, 400);
    const history = body.message !== undefined ? all : all.slice(0, -1);
    const profile = resolveProfile(userId, c.req.header('x-user-email'));

    c.header('Cache-Control', 'no-store');
    return streamSSE(c, async (stream) => {
      const abort = new AbortController();
      stream.onAbort(() => abort.abort());
      try {
        for await (const event of runAgent({ message, history, skills: body.skills, profile, ...deps, signal: abort.signal })) {
          if (event.type === 'delta') await stream.writeSSE({ event: 'delta', data: JSON.stringify({ text: event.text }) });
          else if (event.type === 'tool') await stream.writeSSE({ event: 'tool', data: JSON.stringify({ name: event.name, summary: event.summary }) });
          else await stream.writeSSE({ event: 'done', data: JSON.stringify({ sources: event.sources, skills: event.skills, cached: event.cached, usage: event.usage }) });
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        console.error('Agent failed:', error instanceof Error ? error.message : 'unknown error');
        await stream.writeSSE({ event: 'error', data: JSON.stringify({ error: 'agent_failed' }) });
      }
    });
  });

  app.get('/insights/costs', (c) => c.json(getCostInsights()));

  // Page de démo locale : jamais en production (le core n'est joignable que via la gateway).
  if (process.env['NODE_ENV'] !== 'production') {
    app.get('/demo', (c) => {
      c.header('Content-Security-Policy', "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      return c.html(DEMO_PAGE);
    });
  }
  return app;
}
