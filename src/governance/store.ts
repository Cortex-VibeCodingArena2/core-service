import { desc, eq } from 'drizzle-orm';
import { createDb } from '../db/index.js';
import { alerts, processes } from '../db/schema.js';
import { demoCompany, demoPersonas } from '../demo-data.js';
import type { AlertRecord, GovernanceStore, ProcessRecord } from './types.js';

const companyDomain = demoCompany()?.domain ?? 'cortex-demo.fr';
const personas = demoPersonas() ?? [];
const personaName = (id: string, fallback: string) => personas.find((p) => p.id === id)?.name ?? fallback;
const personaEmail = (id: string, fallback: string) => personas.find((p) => p.id === id)?.email ?? fallback;

const DIRECTION_OWNER = personaName('alexandre', 'Alexandre');
const FINANCE_OWNER = personaName('claire', 'Claire Laurent');
const FINANCE_EMAIL = personaEmail('claire', `claire@${companyDomain}`);
const TECH_LEAD = personaName('thomas', 'Thomas Bernard');
const DPO_OWNER = personaName('camille', 'Camille Petit');
const SEPA_OWNER = personaName('marc', 'Marc Lefèvre');

export const SEED_PROCESSES: ProcessRecord[] = [
  {
    id: 'proc-billing-01',
    title: 'Suivi trésorerie & validation des dépenses cloud / fournisseurs',
    department: 'Finance',
    summary:
      'Encadre le suivi mensuel de la trésorerie (seuil d’alerte 150 000 €), le contrôle des dérives cloud (+12 % sur staging) et la double validation des engagements fournisseurs.',
    owner: FINANCE_OWNER,
    status: 'validated',
    sourceKind: 'google',
    sourceLabel: 'Google Drive · Trésorerie et prévision financière T1 + Gmail Finance',
    steps: [
      `Réception du devis ou de la facture auprès de ${FINANCE_OWNER} (${FINANCE_EMAIL}) et dépôt dans Drive.`,
      'Vérification de la ligne budgétaire et de l’impact sur la projection de trésorerie (seuil 150 000 €).',
      'Arrêt planifié des environnements de staging la nuit et revue des dérives cloud > 10 %.',
      `Double validation écrite (Finance + ${DIRECTION_OWNER}) avant tout engagement fournisseur significatif.`,
    ],
    rules: [
      {
        id: 'r-bill-1',
        text: 'Toute dérive cloud > 10 % ou dépense impactant la marge sous 150 000 € doit être validée par la Direction.',
        severity: 'critical',
      },
      {
        id: 'r-bill-2',
        text: 'Les environnements de staging doivent être coupés la nuit pour maîtriser la facture cloud.',
        severity: 'warning',
      },
    ],
    targetRoles: ['direction', 'finance'],
    updatedAt: '2026-12-03T10:00:00.000Z',
    validatedAt: '12 nov. 2026',
    validatedBy: DIRECTION_OWNER,
  },
  {
    id: 'proc-sepa-02',
    title: 'Déploiement & continuité de la facturation SEPA',
    department: 'Ingénierie',
    summary:
      'Garantit la traçabilité des mises en production du service de facturation (XML ISO 20022, webhooks SEPA) et impose un binôme documenté pour réduire le bus factor (96 %).',
    owner: TECH_LEAD,
    status: 'validated',
    sourceKind: 'google',
    sourceLabel: 'Google Drive · Procédure de déploiement — service de facturation & Runbook SEPA',
    steps: [
      'Valider les tests d’intégration et les migrations SQL sur staging avant fusion sur develop.',
      'Revue croisée obligatoire et consolidation du ticket TECH-042 (documentation API SEPA) pour éviter les doublons.',
      `Vérifier /readyz, la réconciliation des R-transactions et les webhooks SEPA avec l’équipe Tech (${TECH_LEAD} & ${SEPA_OWNER}).`,
    ],
    rules: [
      {
        id: 'r-sepa-1',
        text: 'Toute mise en production sur la facturation SEPA nécessite des tests d’intégration validés sur staging.',
        severity: 'critical',
      },
      {
        id: 'r-sepa-2',
        text: 'Les procédures critiques (mandats XML ISO 20022, worker sepa-settlement) doivent être maîtrisées par au moins deux personnes.',
        severity: 'warning',
      },
    ],
    targetRoles: ['direction', 'tech', 'hr_dpo'],
    updatedAt: '2026-12-01T14:00:00.000Z',
    validatedAt: '9 nov. 2026',
    validatedBy: DIRECTION_OWNER,
  },
  {
    id: 'proc-rgpd-03',
    title: 'Conformité RGPD — conservation des CV & données clients',
    department: 'Conformité & RGPD',
    summary:
      'Encadre la durée de conservation des candidatures (limite CNIL de 2 ans vs 5 ans actuellement en base interne) et interdit tout partage en clair d’IBAN ou coordonnées personnelles.',
    owner: DPO_OWNER,
    status: 'draft',
    sourceKind: 'google',
    sourceLabel: 'Google Drive · Politique RH interne — conservation des CV candidats & Gmail DPO',
    steps: [
      'Purger les CV et dossiers des candidats non retenus au-delà de 2 ans après le dernier contact (recommandation CNIL).',
      'Masquer ou bloquer tout IBAN et numéro de téléphone personnel avant partage ou indexation (Data Cleaner).',
      `Signaler immédiatement tout incident impliquant des données personnelles à ${DPO_OWNER} (délai CNIL 72 h, RGPD Art. 33).`,
    ],
    rules: [
      {
        id: 'r-rgpd-1',
        text: 'Interdiction de transmettre un IBAN ou des coordonnées personnelles en clair dans les échanges non protégés.',
        severity: 'critical',
      },
      {
        id: 'r-rgpd-2',
        text: 'Les CV des candidats non retenus ne doivent pas être conservés plus de 2 ans sans accord exprès (CNIL).',
        severity: 'critical',
      },
    ],
    targetRoles: ['direction', 'hr_dpo'],
    updatedAt: '2026-12-05T09:10:00.000Z',
  },
];

export const SEED_ALERTS: AlertRecord[] = [
  {
    id: 'alert-proc-01',
    kind: 'process_drift',
    severity: 'warning',
    status: 'open',
    title: 'Dérive cloud +12 % — environnements de staging laissés allumés',
    shortContext: 'Écart détecté sur « Suivi trésorerie & validation des dépenses cloud / fournisseurs »',
    sourceLabel: 'Gmail · Dérive cloud +12 % — alerte Finance',
    sourceTool: 'gmail',
    createdAt: '2026-12-05T09:42:00.000Z',
    relatedProcessId: 'proc-billing-01',
    relatedProcessTitle: 'Suivi trésorerie & validation des dépenses cloud / fournisseurs',
    rawExcerpt:
      'La facture cloud progresse de +12 % ce mois-ci à cause des environnements de staging laissés allumés la nuit. Projection de février à 162 400 € pour un seuil d’alerte de 150 000 € (trésorerie disponible : 184 250 €).',
    targetRoles: ['direction', 'finance'],
  },
  {
    id: 'alert-legal-02',
    kind: 'legal_risk',
    severity: 'critical',
    status: 'open',
    title: 'IBAN et téléphones en clair détectés — bloqué par le Data Cleaner',
    shortContext: 'Risque RGPD (Art. 32 & 33) · Mis en quarantaine avant indexation',
    sourceLabel: 'Gmail · TR: Remboursement client avec IBAN en clair',
    sourceTool: 'gmail',
    createdAt: '2026-12-05T09:14:00.000Z',
    legalReference: 'RGPD Art. 32 & 33 · Minimisation & sécurité des données',
    rawExcerpt:
      'Un ticket support transféré contenait un IBAN et des numéros de téléphone personnels en clair. Contenu automatiquement mis en quarantaine avant indexation et signalé au DPO.',
    targetRoles: ['direction', 'hr_dpo'],
  },
  {
    id: 'alert-know-03',
    kind: 'knowledge_concentration',
    severity: 'critical',
    status: 'open',
    title: 'Connaissance critique SEPA concentrée sur une seule personne',
    shortContext: `${SEPA_OWNER} traite 96 % des tickets SEPA et part en congés la semaine prochaine`,
    sourceLabel: 'Google Drive & Agenda · Runbook SEPA & ticket TECH-042',
    sourceTool: 'google_drive',
    createdAt: '2026-12-05T08:30:00.000Z',
    relatedPerson: SEPA_OWNER,
    relatedProcessId: 'proc-sepa-02',
    relatedProcessTitle: 'Déploiement & continuité de la facturation SEPA',
    rawExcerpt:
      `96 % des tickets et opérations sur la facturation SEPA (mandats XML ISO 20022, R-transactions, worker sepa-settlement) passent uniquement par ${SEPA_OWNER}, absent la semaine prochaine. Transfert prioritaire et consolidation du ticket TECH-042 requis.`,
    targetRoles: ['direction', 'tech', 'hr_dpo'],
  },
];

export class MemoryGovernanceStore implements GovernanceStore {
  private readonly processMap = new Map<string, ProcessRecord>();
  private readonly alertMap = new Map<string, AlertRecord>();

  constructor(seed = true) {
    if (seed) {
      for (const proc of SEED_PROCESSES) this.processMap.set(proc.id, structuredClone(proc));
      for (const alert of SEED_ALERTS) this.alertMap.set(alert.id, structuredClone(alert));
    }
  }

  async listProcesses(): Promise<ProcessRecord[]> {
    return [...this.processMap.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getProcess(id: string): Promise<ProcessRecord | null> {
    return this.processMap.get(id) ?? null;
  }

  async upsertProcess(record: ProcessRecord): Promise<ProcessRecord> {
    this.processMap.set(record.id, structuredClone(record));
    return record;
  }

  async deleteProcess(id: string): Promise<boolean> {
    return this.processMap.delete(id);
  }

  async listAlerts(): Promise<AlertRecord[]> {
    return [...this.alertMap.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async getAlert(id: string): Promise<AlertRecord | null> {
    return this.alertMap.get(id) ?? null;
  }

  async upsertAlert(record: AlertRecord, { preserveExisting = false } = {}): Promise<AlertRecord> {
    const existing = this.alertMap.get(record.id);
    if (preserveExisting && existing) return existing;
    this.alertMap.set(record.id, structuredClone(record));
    return record;
  }

  async close(): Promise<void> {}
}

export class PostgresGovernanceStore implements GovernanceStore {
  private readonly pool;
  private readonly db;

  constructor(databaseUrl: string) {
    const conn = createDb(databaseUrl);
    this.pool = conn.pool;
    this.db = conn.db;
  }

  async listProcesses(): Promise<ProcessRecord[]> {
    const rows = await this.db.select().from(processes).orderBy(desc(processes.updatedAt));
    return rows.map((row) => ({
      id: row.id,
      title: row.title,
      department: row.department,
      summary: row.summary,
      owner: row.owner,
      status: row.status === 'validated' ? 'validated' : 'draft',
      sourceKind: row.sourceKind === 'microsoft' || row.sourceKind === 'report' ? row.sourceKind : 'google',
      sourceLabel: row.sourceLabel,
      steps: row.steps,
      rules: row.rules,
      targetRoles: row.targetRoles,
      updatedAt: row.updatedAt,
      validatedAt: row.validatedAt ?? undefined,
      validatedBy: row.validatedBy ?? undefined,
    }));
  }

  async getProcess(id: string): Promise<ProcessRecord | null> {
    const rows = await this.db.select().from(processes).where(eq(processes.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      department: row.department,
      summary: row.summary,
      owner: row.owner,
      status: row.status === 'validated' ? 'validated' : 'draft',
      sourceKind: row.sourceKind === 'microsoft' || row.sourceKind === 'report' ? row.sourceKind : 'google',
      sourceLabel: row.sourceLabel,
      steps: row.steps,
      rules: row.rules,
      targetRoles: row.targetRoles,
      updatedAt: row.updatedAt,
      validatedAt: row.validatedAt ?? undefined,
      validatedBy: row.validatedBy ?? undefined,
    };
  }

  async upsertProcess(record: ProcessRecord): Promise<ProcessRecord> {
    await this.db.insert(processes).values({
      id: record.id,
      title: record.title,
      department: record.department,
      summary: record.summary,
      owner: record.owner,
      status: record.status,
      sourceKind: record.sourceKind,
      sourceLabel: record.sourceLabel,
      steps: record.steps,
      rules: record.rules,
      targetRoles: record.targetRoles,
      validatedAt: record.validatedAt ?? null,
      validatedBy: record.validatedBy ?? null,
      updatedAt: record.updatedAt,
    }).onConflictDoUpdate({
      target: processes.id,
      set: {
        title: record.title,
        department: record.department,
        summary: record.summary,
        owner: record.owner,
        status: record.status,
        sourceKind: record.sourceKind,
        sourceLabel: record.sourceLabel,
        steps: record.steps,
        rules: record.rules,
        targetRoles: record.targetRoles,
        validatedAt: record.validatedAt ?? null,
        validatedBy: record.validatedBy ?? null,
        updatedAt: record.updatedAt,
      },
    });
    return record;
  }

  async deleteProcess(id: string): Promise<boolean> {
    const deleted = await this.db.delete(processes).where(eq(processes.id, id)).returning({ id: processes.id });
    return deleted.length > 0;
  }

  async listAlerts(): Promise<AlertRecord[]> {
    const rows = await this.db.select().from(alerts).orderBy(desc(alerts.createdAt));
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind === 'legal_risk' || row.kind === 'knowledge_concentration' ? row.kind : 'process_drift',
      severity: row.severity === 'critical' || row.severity === 'info' ? row.severity : 'warning',
      status: row.status === 'resolved' ? 'resolved' : 'open',
      title: row.title,
      shortContext: row.shortContext,
      sourceLabel: row.sourceLabel,
      sourceTool:
        row.sourceTool === 'gmail' || row.sourceTool === 'google_drive' || row.sourceTool === 'microsoft_365'
          ? row.sourceTool
          : 'internal',
      createdAt: row.createdAt,
      relatedProcessId: row.relatedProcessId ?? undefined,
      relatedProcessTitle: row.relatedProcessTitle ?? undefined,
      relatedPerson: row.relatedPerson ?? undefined,
      legalReference: row.legalReference ?? undefined,
      rawExcerpt: row.rawExcerpt,
      targetRoles: row.targetRoles,
      aiSummary: row.aiSummary ?? undefined,
    }));
  }

  async getAlert(id: string): Promise<AlertRecord | null> {
    const rows = await this.db.select().from(alerts).where(eq(alerts.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      kind: row.kind === 'legal_risk' || row.kind === 'knowledge_concentration' ? row.kind : 'process_drift',
      severity: row.severity === 'critical' || row.severity === 'info' ? row.severity : 'warning',
      status: row.status === 'resolved' ? 'resolved' : 'open',
      title: row.title,
      shortContext: row.shortContext,
      sourceLabel: row.sourceLabel,
      sourceTool:
        row.sourceTool === 'gmail' || row.sourceTool === 'google_drive' || row.sourceTool === 'microsoft_365'
          ? row.sourceTool
          : 'internal',
      createdAt: row.createdAt,
      relatedProcessId: row.relatedProcessId ?? undefined,
      relatedProcessTitle: row.relatedProcessTitle ?? undefined,
      relatedPerson: row.relatedPerson ?? undefined,
      legalReference: row.legalReference ?? undefined,
      rawExcerpt: row.rawExcerpt,
      targetRoles: row.targetRoles,
      aiSummary: row.aiSummary ?? undefined,
    };
  }

  async upsertAlert(record: AlertRecord, { preserveExisting = false } = {}): Promise<AlertRecord> {
    const insert = this.db.insert(alerts).values({
      id: record.id,
      kind: record.kind,
      severity: record.severity,
      status: record.status,
      title: record.title,
      shortContext: record.shortContext,
      sourceLabel: record.sourceLabel,
      sourceTool: record.sourceTool,
      relatedProcessId: record.relatedProcessId ?? null,
      relatedProcessTitle: record.relatedProcessTitle ?? null,
      relatedPerson: record.relatedPerson ?? null,
      legalReference: record.legalReference ?? null,
      rawExcerpt: record.rawExcerpt,
      targetRoles: record.targetRoles,
      aiSummary: record.aiSummary ?? null,
      createdAt: record.createdAt,
    });
    if (preserveExisting) {
      await insert.onConflictDoNothing({ target: alerts.id });
      return await this.getAlert(record.id) ?? record;
    }
    await insert.onConflictDoUpdate({
      target: alerts.id,
      set: {
        status: record.status,
        severity: record.severity,
        title: record.title,
        shortContext: record.shortContext,
        rawExcerpt: record.rawExcerpt,
        targetRoles: record.targetRoles,
        aiSummary: record.aiSummary ?? null,
      },
    });
    return record;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
