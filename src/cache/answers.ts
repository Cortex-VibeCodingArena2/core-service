/**
 * Version factice, en attendant la partie agent (Théo) : le RAG l'appelle après chaque lot
 * avec les documentKey modifiés ou supprimés, pour vider les réponses en cache qui les citaient.
 */
export async function onDocumentsChanged(_documentKeys: string[]): Promise<void> {}
