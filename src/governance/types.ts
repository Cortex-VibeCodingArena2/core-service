export type ProcessStatus = 'draft' | 'validated';
export type ProcessSourceKind = 'google' | 'microsoft' | 'report';

export interface ProcessRule {
  id: string;
  text: string;
  severity: 'critical' | 'warning';
}

export interface ProcessRecord {
  id: string;
  title: string;
  department: string;
  summary: string;
  owner: string;
  status: ProcessStatus;
  sourceKind: ProcessSourceKind;
  sourceLabel: string;
  steps: string[];
  rules: ProcessRule[];
  targetRoles: string[];
  updatedAt: string;
  validatedAt?: string;
  validatedBy?: string;
}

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
  aiSummary?: AlertAiSummary;
}

export interface GovernanceStore {
  listProcesses(): Promise<ProcessRecord[]>;
  getProcess(id: string): Promise<ProcessRecord | null>;
  upsertProcess(record: ProcessRecord): Promise<ProcessRecord>;
  deleteProcess(id: string): Promise<boolean>;
  listAlerts(): Promise<AlertRecord[]>;
  getAlert(id: string): Promise<AlertRecord | null>;
  upsertAlert(record: AlertRecord, options?: { preserveExisting?: boolean }): Promise<AlertRecord>;
  close?(): Promise<void>;
}
