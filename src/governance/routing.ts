import { findMemberByNameOrEmail, type OrgMember } from './org.js';
import type { AlertRecord, ProcessRecord } from './types.js';

export type RoutableAlert = Pick<AlertRecord, 'kind' | 'relatedPerson' | 'relatedProcessId'>;

export type AlertInput = Omit<AlertRecord, 'recipients' | 'readBy'> &
  Partial<Pick<AlertRecord, 'recipients' | 'readBy'>>;

function isDpoRole(role: string): boolean {
  const normalized = role.trim().toLowerCase();
  return normalized === 'dpo' || normalized === 'hr_dpo';
}

/**
 * Calcule la liste dédupliquée des identifiants de membres destinataires d'une alerte.
 *
 * Règles :
 * - Personne concernée (`relatedPerson`) si identifiée, puis SON manager direct uniquement
 *   (jamais de N+2 : la direction voit tout par ailleurs via `canViewAlert`).
 * - Filtrage par fonction selon le type :
 *   - `legal_risk` → membres `dpo`/`hr_dpo` (+ personne concernée et son manager direct si connus)
 *   - `knowledge_concentration` → personne concernée + son manager direct + `dpo`/`hr_dpo` (RH)
 *   - `process_drift` → responsable (`owner`) du processus concerné + personne concernée et son manager direct
 * - Aucune fuite inter-fonction : aucun autre département n'est ajouté.
 */
export function resolveAlertRecipients(
  alert: RoutableAlert,
  org: readonly OrgMember[],
  processes: readonly ProcessRecord[] = [],
): string[] {
  if (org.length === 0) return [];

  const byId = new Map<string, OrgMember>(org.map((m) => [m.id, m]));
  const recipients = new Set<string>();

  const person = findMemberByNameOrEmail(org, alert.relatedPerson);
  const directManager =
    person?.managerId && person.managerId !== person.id
      ? byId.get(person.managerId)
      : undefined;

  const addDpoMembers = () => {
    for (const member of org) {
      if (isDpoRole(member.role)) recipients.add(member.id);
    }
  };

  if (alert.kind === 'legal_risk') {
    addDpoMembers();
    if (person) recipients.add(person.id);
    if (directManager) recipients.add(directManager.id);
  } else if (alert.kind === 'knowledge_concentration') {
    if (person) recipients.add(person.id);
    if (directManager) recipients.add(directManager.id);
    addDpoMembers();
  } else if (alert.kind === 'process_drift') {
    if (alert.relatedProcessId) {
      const proc = processes.find((p) => p.id === alert.relatedProcessId);
      if (proc) {
        const owner = findMemberByNameOrEmail(org, proc.owner);
        if (owner) recipients.add(owner.id);
      }
    }
    if (person) recipients.add(person.id);
    if (directManager) recipients.add(directManager.id);
  }

  return [...recipients];
}

/**
 * Complète une alerte avec `recipients` calculés depuis l'organigramme et `readBy` initialisé.
 */
export function withRecipients(
  alert: AlertInput,
  org: readonly OrgMember[],
  processes: readonly ProcessRecord[] = [],
): AlertRecord {
  return {
    ...alert,
    recipients: resolveAlertRecipients(alert, org, processes),
    readBy: alert.readBy ?? [],
  };
}

/**
 * Complète les `recipients` d'une alerte s'ils sont encore vides (ex. alertes pré-chargées/seedées
 * ou migrées avant le routage par organigramme), sans toucher aux alertes déjà routées.
 */
export function ensureAlertRecipients(
  alert: AlertRecord,
  org: readonly OrgMember[],
  processes: readonly ProcessRecord[] = [],
): AlertRecord {
  if (alert.recipients.length > 0 || org.length === 0) return alert;
  return withRecipients(alert, org, processes);
}
