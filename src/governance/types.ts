import type { OrgMember } from './org.js';

export type { OrgMember };

/** `draft` = proposé (en attente), `validated` = référence pour les alertes, `rejected` = écarté. */
export type ProcessStatus = 'draft' | 'validated' | 'rejected';
/** Origine du contenu : un document (Drive, SharePoint, fichier déposé) ou une saisie manuelle. */
export type ProcessSourceKind = 'google' | 'microsoft' | 'report' | 'manual';

export interface ProcessRule {
  id: string;
  text: string;
  severity: 'critical' | 'warning';
  /** Où un écart se voit (« mail d'envoi d'un bon de commande au fournisseur »). Aide le LLM, jamais bloquant. */
  signal?: string;
}

/** Ce à quoi le processus s'applique : sert à cibler les contenus comparés au processus. */
export interface ProcessScope {
  description: string;
  keywords: string[];
  /** Outils sources concernés (`gmail`, `google_drive`…) ; vide = tous. */
  sources: string[];
}

export interface ProcessRecord {
  id: string;
  parentId?: string;
  title: string;
  department: string;
  summary: string;
  trigger?: string;
  owner: string;
  status: ProcessStatus;
  /** Numéro de la dernière version validée (0 = jamais validé). */
  version: number;
  sourceKind: ProcessSourceKind;
  sourceLabel: string;
  /** Clé du document indexé dont le processus est tiré, s'il y en a un. */
  sourceDocumentKey?: string;
  steps: string[];
  rules: ProcessRule[];
  appliesTo: ProcessScope;
  /** Identifiants des processus appelés par celui-ci (ex. recrutement → onboarding). */
  calls: string[];
  targetRoles: string[];
  updatedAt: string;
  validatedAt?: string;
  validatedBy?: string;
  rejectedAt?: string;
  rejectedBy?: string;
  rejectionReason?: string;
}

/** Copie figée d'un processus au moment de sa validation. */
export interface ProcessVersion {
  processId: string;
  version: number;
  snapshot: ProcessRecord;
  validatedAt: string;
  validatedBy: string;
}

export const EMPTY_SCOPE: ProcessScope = { description: '', keywords: [], sources: [] };

export type AlertKind = 'process_drift' | 'legal_risk' | 'knowledge_concentration';
export type AlertSeverity = 'critical' | 'warning' | 'info';
export type AlertStatus = 'open' | 'resolved';

export interface AlertAiSummary {
  summary: string;
  impact: string;
  recommendation: string;
  generatedAt: string;
  mode: 'live' | 'fallback';
}

export interface AlertRecord {
  id: string;
  kind: AlertKind;
  severity: AlertSeverity;
  status: AlertStatus;
  title: string;
  shortContext: string;
  sourceLabel: string;
  sourceTool: 'gmail' | 'google_drive' | 'microsoft_365' | 'internal';
  createdAt: string;
  relatedProcessId?: string;
  relatedProcessTitle?: string;
  relatedPerson?: string;
  legalReference?: string;
  rawExcerpt: string;
  targetRoles: string[];
  recipients: string[];
  readBy: string[];
  aiSummary?: AlertAiSummary;
}

export interface GovernanceStore {
  listProcesses(): Promise<ProcessRecord[]>;
  getProcess(id: string): Promise<ProcessRecord | null>;
  upsertProcess(record: ProcessRecord): Promise<ProcessRecord>;
  /** Supprime aussi les versions du processus. */
  deleteProcess(id: string): Promise<boolean>;
  /** Versions validées d'un processus, de la plus récente à la plus ancienne. */
  listProcessVersions(processId: string): Promise<ProcessVersion[]>;
  saveProcessVersion(version: ProcessVersion): Promise<ProcessVersion>;
  /** Dernière version validée de chaque processus qui en a une. */
  latestProcessVersions(): Promise<ProcessVersion[]>;
  listAlerts(): Promise<AlertRecord[]>;
  getAlert(id: string): Promise<AlertRecord | null>;
  upsertAlert(record: AlertRecord, options?: { preserveExisting?: boolean }): Promise<AlertRecord>;
  listOrgMembers(): Promise<OrgMember[]>;
  getOrgMember(id: string): Promise<OrgMember | null>;
  upsertOrgMember?(member: OrgMember): Promise<OrgMember>;
  replaceOrgMembers(members: OrgMember[]): Promise<OrgMember[]>;
  close?(): Promise<void>;
}
