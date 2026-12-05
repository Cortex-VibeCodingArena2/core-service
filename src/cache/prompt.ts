import { createHash } from 'node:crypto';

// Cache de prompt (niveau 1). Mistral n'a pas de marqueur explicite comme `cache_control` :
// il met en cache automatiquement le plus long préfixe déjà vu, par blocs de 64 tokens,
// et facture ces tokens à 10 %. Notre travail est donc :
//   1. garder le préfixe stable (points 1 à 3 du contexte) identique au caractère près ;
//   2. envoyer un `prompt_cache_key` dérivé de ce préfixe, pour router les requêtes qui le
//      partagent vers le même cache. La clé ne contient aucune donnée utilisateur ;
//   3. lire `usage.prompt_tokens_details.cached_tokens` (fait par le client Mistral).

/** Marque la fin du préfixe stable dans le message système (utile pour le débogage et les tests). */
export const STABLE_PREFIX_END = '\n\n<!-- fin du préfixe stable -->\n\n';

export function promptCacheKey(stablePrefix: string): string {
  return `cortex-core-${createHash('sha256').update(stablePrefix).digest('hex').slice(0, 24)}`;
}
