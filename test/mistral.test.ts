import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMistralClient } from '../src/agent/mistral.js';
import type { LlmChunk, ToolDef } from '../src/agent/types.js';

function sse(...parts: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

async function collect(stream: AsyncIterable<LlmChunk>): Promise<LlmChunk[]> {
  const chunks: LlmChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

test('envoie la requête et émet deux deltas de texte, puis l’usage', async () => {
  const messages = [{ role: 'user', content: 'Bonjour' }] as const;
  const controller = new AbortController();
  const { signal } = controller;
  const client = createMistralClient({
    apiKey: 'cle-test',
    model: 'mistral-medium-latest',
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.mistral.ai/v1/chat/completions');
      assert.equal(init?.method, 'POST');
      assert.ok(init?.signal instanceof AbortSignal);
      assert.equal(init.signal.aborted, false);
      controller.abort();
      assert.equal(init.signal.aborted, true);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer cle-test');
      assert.equal(new Headers(init?.headers).get('content-type'), 'application/json');
      const body = init?.body;
      assert.ok(typeof body === 'string');
      assert.deepEqual(JSON.parse(body), {
        model: 'mistral-medium-latest',
        messages,
        stream: true,
        temperature: 0.2,
        prompt_cache_key: 'cortex-test',
      });
      return sse(
        ': commentaire\r\n\r\nda',
        'ta: {"choices":[{"delta":{"content":"Bon',
        'jour"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":[',
        '{"type":"text","text":" à"},{"type":"image"},{"type":"text","text":" tous"}]}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":8,',
        '"prompt_tokens_details":{"cached_tokens":30}}}\n\ndata: [DONE]\n',
        'data: ignoré après la fin\n',
      );
    },
  });

  assert.deepEqual(await collect(client.stream({
    messages: [...messages],
    tools: [],
    promptCacheKey: 'cortex-test',
    signal,
  })), [
    { type: 'text', text: 'Bonjour' },
    { type: 'text', text: ' à tous' },
    { type: 'usage', usage: { promptTokens: 42, completionTokens: 8, cachedTokens: 30 } },
  ]);
});

test('assemble les appels fragmentés et complète un identifiant absent', async () => {
  const tools: ToolDef[] = [{
    type: 'function',
    function: { name: 'chercher', description: 'Cherche un élément', parameters: {} },
  }];
  const client = createMistralClient({
    apiKey: 'cle-test',
    model: 'mistral-medium-latest',
    baseUrl: 'https://mistral.test/v1/',
    temperature: 0,
    fetchImpl: async (url, init) => {
      assert.equal(url, 'https://mistral.test/v1/chat/completions');
      const body = init?.body;
      assert.ok(typeof body === 'string');
      assert.deepEqual(JSON.parse(body), {
        model: 'mistral-medium-latest',
        messages: [],
        tools,
        tool_choice: 'auto',
        stream: true,
        temperature: 0,
      });
      return sse(
        'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
          { index: 1, id: 'appel-1', function: { name: 'chercher', arguments: '{"q":' } },
          { index: 0, function: { name: 'chercher', arguments: '{}' } },
        ] } }] }) + '\n\n',
        'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [
          { index: 1, id: 'autre-id', function: { name: 'autre-nom', arguments: '"projet"}' } },
        ] }, finish_reason: 'tool_calls' }] }) + '\n\n',
        'data: [DONE]',
      );
    },
  });

  const chunks = await collect(client.stream({ messages: [], tools }));
  const first = chunks[0];
  assert.ok(first?.type === 'tool_calls');
  const generatedId = first.calls[0]?.id ?? '';
  assert.match(generatedId, /^[A-Za-z0-9]{9}$/);
  assert.deepEqual(chunks, [
    { type: 'tool_calls', calls: [
      { id: generatedId, type: 'function', function: { name: 'chercher', arguments: '{}' } },
      { id: 'appel-1', type: 'function', function: { name: 'chercher', arguments: '{"q":"projet"}' } },
    ] },
    { type: 'usage', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } },
  ]);
});

test('lève une erreur HTTP 401 avec un extrait du corps limité à 500 caractères', async () => {
  const body = 'Non autorisé. '.repeat(50);
  const client = createMistralClient({
    apiKey: 'cle-test',
    model: 'mistral-medium-latest',
    fetchImpl: async () => new Response(body, { status: 401 }),
  });

  await assert.rejects(collect(client.stream({ messages: [], tools: [] })), {
    name: 'Error',
    message: `Mistral 401: ${body.slice(0, 500)}`,
  });
});

test('réessaie après un 429 en respectant retry-after, puis réussit', async () => {
  const waits: number[] = [];
  let calls = 0;
  const client = createMistralClient({
    apiKey: 'cle-test',
    model: 'mistral-medium-latest',
    sleep: async (ms) => { waits.push(ms); },
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return new Response('rate limited', { status: 429, headers: { 'retry-after': '2' } });
      if (calls === 2) return new Response('oops', { status: 503 });
      return sse('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n');
    },
  });
  const chunks = await collect(client.stream({ messages: [{ role: 'user', content: 'x' }], tools: [] }));
  assert.equal(calls, 3);
  assert.deepEqual(waits, [2_000, 2_000]);
  assert.deepEqual(chunks.filter((c) => c.type === 'text'), [{ type: 'text', text: 'ok' }]);
});

test('abandonne après maxRetries et ne réessaie pas une erreur 400', async () => {
  let calls = 0;
  const limited = createMistralClient({
    apiKey: 'cle-test', model: 'm', maxRetries: 2, sleep: async () => undefined,
    fetchImpl: async () => { calls++; return new Response('rate limited', { status: 429 }); },
  });
  await assert.rejects(collect(limited.stream({ messages: [{ role: 'user', content: 'x' }], tools: [] })), /Mistral 429/);
  assert.equal(calls, 3);
  calls = 0;
  const invalid = createMistralClient({
    apiKey: 'cle-test', model: 'm', sleep: async () => undefined,
    fetchImpl: async () => { calls++; return new Response('bad', { status: 400 }); },
  });
  await assert.rejects(collect(invalid.stream({ messages: [{ role: 'user', content: 'x' }], tools: [] })), /Mistral 400/);
  assert.equal(calls, 1);
});
