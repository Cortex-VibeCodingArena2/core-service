import { createHash } from 'node:crypto';

export interface Embedder {
  readonly dim: number;
  readonly model: string;
  /** Textes à indexer (chunks). */
  embedPassages(texts: string[]): Promise<number[][]>;
  /** Question de l'utilisateur. */
  embedQuery(text: string): Promise<number[]>;
}

const BATCH = 16;

type Extractor = (texts: string[], opts: { pooling: 'mean'; normalize: true }) => Promise<{ tolist(): number[][] }>;

/**
 * multilingual-e5 en local (transformers.js + onnxruntime-node).
 * Les modèles e5 exigent les préfixes `query: ` et `passage: ` : sans eux, la qualité chute.
 */
export class E5Embedder implements Embedder {
  private extractor: Promise<Extractor> | null = null;

  constructor(
    readonly model: string,
    readonly dim: number,
    private readonly options: { cacheDir: string; offline: boolean },
  ) {}

  private load() {
    this.extractor ??= (async () => {
      const { pipeline, env } = await import('@huggingface/transformers');
      env.cacheDir = this.options.cacheDir;
      env.allowRemoteModels = !this.options.offline;
      const extractor = await pipeline('feature-extraction', this.model, { dtype: 'q8' });
      return extractor as unknown as Extractor;
    })();
    this.extractor.catch(() => { this.extractor = null; });
    return this.extractor;
  }

  async warmup() {
    await this.embedQuery('warmup');
  }

  private async run(texts: string[]) {
    const extractor = await this.load();
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH) {
      const tensor = await extractor(texts.slice(i, i + BATCH), { pooling: 'mean', normalize: true });
      out.push(...tensor.tolist());
    }
    for (const v of out) {
      if (v.length !== this.dim) throw new Error(`Embedding dimension ${v.length} != EMBEDDING_DIM ${this.dim}`);
    }
    return out;
  }

  embedPassages(texts: string[]) {
    return this.run(texts.map((t) => `passage: ${t}`));
  }

  async embedQuery(text: string) {
    return (await this.run([`query: ${text}`]))[0]!;
  }
}

/**
 * Embeddings déterministes sans modèle, pour les tests unitaires uniquement :
 * sac de mots haché, normalisé. Deux textes qui partagent des mots sont proches.
 */
export class HashEmbedder implements Embedder {
  readonly model = 'hash';
  constructor(readonly dim = 64) {}

  private vec(text: string) {
    const v = new Array<number>(this.dim).fill(0);
    for (const word of text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]{3,}/g) ?? []) {
      const h = createHash('sha1').update(word).digest();
      v[h.readUInt32BE(0) % this.dim]! += 1;
    }
    const n = Math.hypot(...v) || 1;
    return v.map((x) => x / n);
  }

  async embedPassages(texts: string[]) { return texts.map((t) => this.vec(t)); }
  async embedQuery(text: string) { return this.vec(text); }
}
