export type OpenAiJsonCall = {
  apiKey: string;
  model: string;
  baseUrl?: string;
  system: string;
  user: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export async function callOpenAiJson({
  apiKey,
  model,
  baseUrl = 'https://api.openai.com/v1',
  system,
  user,
  fetchImpl = fetch,
  timeoutMs = 30_000,
  signal,
}: OpenAiJsonCall): Promise<unknown> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const response = await fetchImpl(`${baseUrl.replace(/([^/])\/+$/, '$1')}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
    signal: combined,
  });

  if (!response.ok) {
    throw new Error(`OpenAI ${response.status}: ${(await response.text()).slice(0, 500)}`);
  }

  const payload = await response.json() as { choices?: Array<{ message?: { content?: string | null } }> };
  const raw = payload.choices?.[0]?.message?.content ?? '{}';
  return JSON.parse(raw) as unknown;
}
