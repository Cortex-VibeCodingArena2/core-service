import { randomInt } from 'node:crypto';
import type { LlmChunk, LlmClient, ToolCall, Usage } from './types.js';

type MistralChunk = {
  choices?: Array<{
    delta?: {
      content?: string | Array<{ type: string; text?: string }> | null;
      tool_calls?: Array<{
        id?: string;
        index?: number;
        function: { name?: string; arguments?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
};

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      yield* lines;
      if (done) {
        yield buffer;
        return;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function createCallId(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  // Mistral attend des identifiants de 9 caractères alphanumériques.
  return Array.from({ length: 9 }, () => alphabet.charAt(randomInt(alphabet.length))).join('');
}

export function createMistralClient({
  apiKey,
  model,
  baseUrl = 'https://api.mistral.ai/v1',
  fetchImpl = fetch,
  temperature = 0.2,
  timeoutMs = 60_000,
  maxRetries = 4,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  temperature?: number;
  timeoutMs?: number;
  /** Nouvelles tentatives sur 429/5xx (limite de débit de la clé Mistral partagée). */
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}): LlmClient {
  return {
    async *stream(request): AsyncGenerator<LlmChunk> {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout;
      const body = JSON.stringify({
        model,
        messages: request.messages,
        ...(request.tools.length > 0 && { tools: request.tools, tool_choice: 'auto' }),
        stream: true,
        temperature,
        ...(request.promptCacheKey && { prompt_cache_key: request.promptCacheKey }),
      });
      let response: Response;
      for (let attempt = 0; ; attempt++) {
        response = await fetchImpl(`${baseUrl.replace(/([^/])\/+$/, '$1')}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body,
          signal,
        });
        const retryable = response.status === 429 || response.status >= 500;
        if (response.ok || !retryable || attempt >= maxRetries || signal.aborted) break;
        await response.body?.cancel().catch(() => undefined);
        const header = response.headers.get('retry-after')?.trim();
        const seconds = header && /^\d+(?:\.\d+)?$/.test(header) ? Number(header) : undefined;
        await sleep(Math.min(seconds !== undefined ? seconds * 1_000 : 1_000 * 2 ** attempt, 30_000));
      }

      if (!response.ok) {
        throw new Error(`Mistral ${response.status}: ${(await response.text()).slice(0, 500)}`);
      }

      const calls = new Map<number, ToolCall>();
      let usage: Usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 };

      if (response.body) {
        for await (const line of readLines(response.body)) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') break;
          if (!data) continue;

          const chunk = JSON.parse(data) as MistralChunk;
          const delta = chunk.choices?.[0]?.delta;
          const content = delta?.content;
          const text = typeof content === 'string'
            ? content
            : content?.filter((part) => part.type === 'text').map((part) => part.text).join('');
          if (text) yield { type: 'text', text };

          delta?.tool_calls?.forEach((fragment, position) => {
            const index = fragment.index ?? position;
            let call = calls.get(index);
            if (!call) {
              call = { id: '', type: 'function', function: { name: '', arguments: '' } };
              calls.set(index, call);
            }
            call.id ||= fragment.id ?? '';
            call.function.name ||= fragment.function.name ?? '';
            call.function.arguments += fragment.function.arguments ?? '';
          });

          if (chunk.usage) {
            usage = {
              promptTokens: chunk.usage.prompt_tokens ?? 0,
              completionTokens: chunk.usage.completion_tokens ?? 0,
              cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
            };
          }
        }
      }

      if (calls.size > 0) {
        const orderedCalls = [...calls].sort(([left], [right]) => left - right).map(([, call]) => {
          call.id ||= createCallId();
          return call;
        });
        yield { type: 'tool_calls', calls: orderedCalls };
      }
      yield { type: 'usage', usage };
    },
  };
}
