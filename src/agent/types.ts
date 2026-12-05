// Contrats partagés par l'agent et le RAG à 2 corpus (`internal` et `legal`).

export type Corpus = 'internal' | 'legal';

export type Passage = {
  documentKey: string; // `${connector}:${source_tool}:${source_id}`
  title: string | null;
  url: string | null;
  excerpt: string;
  score: number;
  contentType: string;
  author: string | null;
  timestamp: string;
  metadata: Record<string, unknown>;
};

export type UserIdentity = { id: string; email: string; domain: string; role?: string };

export type UserProfile = UserIdentity & { role: string; name: string; team: string };

export type SearchInput = {
  query: string;
  user: UserIdentity;
  k?: number;
  filters?: { corpus?: Corpus; connector?: string; contentType?: string[]; law?: string };
};

export type SearchKnowledge = (input: SearchInput) => Promise<Passage[]>;

/** Cherche les processus validés qui répondent à une demande (« comment faire X ? ») ; renvoie des fiches texte. */
export type LookupProcesses = (query: string) => Promise<string>;

// --- Fournisseur LLM (format « chat completions » de Mistral) ---

export type ToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
};

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string; name: string };

export type ToolDef = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

export type Usage = {
  promptTokens: number; // tous les tokens d'entrée, cache compris
  completionTokens: number;
  cachedTokens: number; // part de promptTokens servie par le cache du fournisseur
};

export type LlmChunk =
  | { type: 'text'; text: string }
  | { type: 'tool_calls'; calls: ToolCall[] }
  | { type: 'usage'; usage: Usage };

export type LlmRequest = {
  messages: ChatMessage[];
  tools: ToolDef[];
  promptCacheKey?: string;
  signal?: AbortSignal;
};

export interface LlmClient {
  /** Un appel au modèle. Émet le texte au fil de l'eau, puis les appels d'outils complets, puis l'usage. */
  stream(request: LlmRequest): AsyncIterable<LlmChunk>;
}
