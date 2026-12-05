/** Reciprocal Rank Fusion : score = somme de 1 / (K + rang) sur chaque classement. */
export const RRF_K = 60;

export function rrf<T extends string | number>(rankings: T[][], k = RRF_K) {
  const scores = new Map<T, number>();
  for (const ranking of rankings) {
    ranking.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  }
  return [...scores.entries()].sort((a, b) => b[1] - a[1]);
}
