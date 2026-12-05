import type { ProcessRecord, ProcessRule } from './types.js';

export interface InheritedProcessRule extends ProcessRule {
  fromProcessId: string;
  fromProcessTitle: string;
}

export type EffectiveProcessRule = ProcessRule & {
  fromProcessId?: string;
  fromProcessTitle?: string;
};

export interface ProcessWithHierarchy extends Omit<ProcessRecord, 'parentId' | 'trigger'> {
  parentId: string | null;
  trigger: string | null;
  level: number;
  inheritedRules: InheritedProcessRule[];
}

/**
 * Retourne les ancêtres d'un processus, du parent direct jusqu'à la racine.
 * Protégé contre les cycles et les références de parent inexistantes.
 */
export function processAncestors(
  process: ProcessRecord,
  all: readonly ProcessRecord[],
): ProcessRecord[] {
  if (!process.parentId) return [];
  const byId = new Map<string, ProcessRecord>(all.map((p) => [p.id, p]));
  const ancestors: ProcessRecord[] = [];
  const visited = new Set<string>([process.id]);

  let currentParentId: string | undefined = process.parentId;
  while (currentParentId) {
    if (visited.has(currentParentId)) break;
    const parent = byId.get(currentParentId);
    if (!parent) break;
    visited.add(parent.id);
    ancestors.push(parent);
    currentParentId = parent.parentId;
  }

  return ancestors;
}

/** Profondeur d'un processus dans la pyramide (0 = processus racine). */
export function processLevel(
  process: ProcessRecord,
  all: readonly ProcessRecord[],
): number {
  return processAncestors(process, all).length;
}

/**
 * Règles héritées de tous les ancêtres, ordonnées de la racine vers le parent direct.
 */
export function inheritedRules(
  process: ProcessRecord,
  all: readonly ProcessRecord[],
): InheritedProcessRule[] {
  const ancestorsRootFirst = [...processAncestors(process, all)].reverse();
  const rules: InheritedProcessRule[] = [];
  for (const ancestor of ancestorsRootFirst) {
    for (const rule of ancestor.rules) {
      rules.push({
        ...rule,
        fromProcessId: ancestor.id,
        fromProcessTitle: ancestor.title,
      });
    }
  }
  return rules;
}

/** Règles effectives applicables à un processus : règles héritées puis règles propres. */
export function effectiveRules(
  process: ProcessRecord,
  all: readonly ProcessRecord[],
): EffectiveProcessRule[] {
  return [...inheritedRules(process, all), ...process.rules];
}

/**
 * Vérifie si rattacher `processId` sous `newParentId` créerait un cycle.
 */
export function wouldCreateCycle(
  processId: string,
  newParentId: string | null | undefined,
  all: readonly ProcessRecord[],
): boolean {
  if (!newParentId) return false;
  if (newParentId === processId) return true;

  const byId = new Map<string, ProcessRecord>(all.map((p) => [p.id, p]));
  const visited = new Set<string>();
  let currentId: string | undefined = newParentId;

  while (currentId) {
    if (currentId === processId) return true;
    if (visited.has(currentId)) return false;
    visited.add(currentId);
    currentId = byId.get(currentId)?.parentId;
  }

  return false;
}

/** Enrichit un processus avec les champs hiérarchiques calculés pour les réponses API. */
export function withProcessHierarchy(
  process: ProcessRecord,
  all: readonly ProcessRecord[],
): ProcessWithHierarchy {
  const trigger = process.trigger?.trim();
  return {
    ...process,
    parentId: process.parentId ?? null,
    trigger: trigger && trigger.length > 0 ? trigger : null,
    level: processLevel(process, all),
    inheritedRules: inheritedRules(process, all),
  };
}
