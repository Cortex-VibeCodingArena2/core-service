export interface GovernanceQueue {
  /** Empile une tâche d'évaluation exécutée en arrière-plan, strictement une à la fois. */
  enqueue(task: () => Promise<void>): void;
  /** Attend que toutes les tâches actuellement en file (et en cours) soient terminées. */
  idle(): Promise<void>;
  /** Nombre de tâches en attente ou en cours d'exécution. */
  readonly pending: number;
}

/**
 * File FIFO sérialisée pour les évaluations de gouvernance post-ingestion :
 * exécute une tâche à la fois sans bloquer la réponse HTTP, en journalisant toute erreur
 * sans interrompre les tâches suivantes.
 */
export function createGovernanceQueue(
  onError: (error: unknown) => void = (error) => console.error('evaluateIngestedEvents failed', error),
): GovernanceQueue {
  let tail: Promise<void> = Promise.resolve();
  let pendingCount = 0;

  return {
    enqueue(task: () => Promise<void>) {
      pendingCount += 1;
      tail = tail.then(async () => {
        try {
          await task();
        } catch (error) {
          onError(error);
        } finally {
          pendingCount -= 1;
        }
      });
    },
    async idle() {
      while (pendingCount > 0) {
        await tail;
      }
    },
    get pending() {
      return pendingCount;
    },
  };
}
