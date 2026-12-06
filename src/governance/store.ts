import { asc, desc, eq } from 'drizzle-orm';
import { createReadWriteDb } from '../db/index.js';
import { alerts, orgMembers, processes, processVersions } from '../db/schema.js';
import { demoCompany, demoPersonas } from '../demo-data.js';
import { SEED_ORG_MEMBERS } from './org.js';
import { ensureAlertRecipients, withRecipients, type AlertInput } from './routing.js';
import { EMPTY_SCOPE } from './types.js';
import type { AlertRecord, GovernanceStore, OrgMember, ProcessRecord, ProcessVersion } from './types.js';

export const SEED_ROOT_PROCESS_ID = 'proc-company-00';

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
    id: SEED_ROOT_PROCESS_ID,
    title: "Règles communes de l'entreprise",
    department: 'Direction',
    summary:
      'Socle de gouvernance fixé par la Direction et applicable à l’ensemble des services. Chaque département décline ces règles communes dans ses propres processus opérationnels.',
    trigger:
      'À chaque engagement financier significatif, traitement de données personnelles ou opération critique dans l’entreprise',
    owner: 'Alexandre Moreau',
    status: 'validated',
    version: 1,
    sourceKind: 'google',
    sourceLabel: 'Google Drive · Charte_Gouvernance_Entreprise_2026.pdf',
    steps: [
      'Diffusion des règles communes de la Direction auprès de chaque responsable de service.',
      'Déclinaison obligatoire dans les processus opérationnels propres à chaque département.',
      'Revue annuelle de conformité et mise à jour validée en comité de direction.',
    ],
    rules: [
      {
        id: 'r-corp-1',
        text: 'Tout engagement financier ou paiement significatif exige une validation à deux niveaux.',
        severity: 'critical',
        signal: 'Approbations jointes à un ordre de paiement',
      },
      {
        id: 'r-corp-2',
        text: 'Les données personnelles doivent être protégées, minimisées et conservées dans le strict respect des durées légales (RGPD).',
        severity: 'critical',
        signal: 'Durée de conservation indiquée dans le registre RGPD',
      },
      {
        id: 'r-corp-3',
        text: 'Les opérations critiques doivent être documentées et partagées pour éviter tout point de défaillance unique.',
        severity: 'warning',
        signal: 'Procédure critique dans la documentation partagée',
      },
    ],
    appliesTo: {
      description: 'Couvre les engagements financiers, les traitements de données personnelles et les opérations critiques de tous les services.',
      keywords: ['engagement', 'paiement', 'validation', 'données personnelles', 'rgpd', 'opérations critiques'],
      sources: [],
    },
    calls: [],
    targetRoles: [],
    updatedAt: '2026-11-01T09:00:00.000Z',
    validatedAt: '1 nov. 2026',
    validatedBy: 'Alexandre Moreau',
  },
  {
    id: 'proc-billing-01',
    parentId: SEED_ROOT_PROCESS_ID,
    title: 'Validation des factures & achats fournisseurs',
    department: 'Finance',
    summary:
      'Encadre toute dépense fournisseur supérieure à 2 500 € avant engagement ou règlement, afin d’éviter les engagements non budgétés et les doublons.',
    trigger:
      'Lors de la réception d’un devis ou d’une facture fournisseur supérieure à 2 500 € HT, ou d’une demande de changement de RIB',
    owner: FINANCE_OWNER,
    status: 'validated',
    version: 1,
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
        signal: 'Mail d’envoi du bon de commande au fournisseur',
      },
      {
        id: 'r-bill-2',
        text: 'Toute modification de RIB fournisseur doit faire l’objet d’un contre-appel enregistré.',
        severity: 'critical',
        signal: 'Trace du contre-appel après une demande de changement de RIB',
      },
    ],
    appliesTo: {
      description: 'Couvre les achats fournisseurs de plus de 2 500 € HT et les demandes de changement de RIB.',
      keywords: ['devis', 'facture', 'fournisseur', 'bon de commande', 'règlement', 'rib', 'contre-appel'],
      sources: [],
    },
    calls: [],
    targetRoles: ['direction', 'finance'],
    updatedAt: '2026-12-03T10:00:00.000Z',
    validatedAt: '12 nov. 2026',
    validatedBy: DIRECTION_OWNER,
  },
  {
    id: 'proc-sepa-02',
    parentId: SEED_ROOT_PROCESS_ID,
    title: 'Déploiement & continuité de la passerelle SEPA',
    department: 'Ingénierie',
    summary:
      'Garantit la traçabilité des mises en production sur la facturation récurrente et impose une documentation partagée pour éviter tout point de défaillance unique.',
    trigger:
      'Avant toute mise en production ou modification de la passerelle SEPA et du moteur de facturation récurrente',
    owner: TECH_LEAD,
    status: 'validated',
    version: 1,
    sourceKind: 'report',
    sourceLabel: 'Rapport importé · Audit_Continuite_Tech_Q4.md',
    steps: [
      'Valider les tests d’intégration et les migrations SQL sur staging avant fusion sur develop.',
      'Revue croisée obligatoire et consolidation du ticket TECH-042 (documentation API SEPA) pour éviter les doublons.',
      `Vérifier /readyz, la réconciliation des R-transactions et les webhooks SEPA avec l’équipe Tech (${TECH_LEAD} & ${SEPA_OWNER}).`,
    ],
    rules: [
      {
        id: 'r-sepa-1',
        text: 'Toute mise en production sur la facturation nécessite une revue par un pair documentée.',
        severity: 'critical',
        signal: 'Approbation d’un pair dans la fiche de changement',
      },
      {
        id: 'r-sepa-2',
        text: 'Les procédures critiques (mandats XML ISO 20022, worker sepa-settlement) doivent être maîtrisées par au moins deux personnes.',
        severity: 'warning',
        signal: 'Responsables identifiés dans le runbook SEPA',
      },
    ],
    appliesTo: {
      description: 'Couvre les mises en production et la continuité de la passerelle SEPA et de la facturation récurrente.',
      keywords: ['sepa', 'facturation', 'mise en production', 'fiche de changement', 'revue croisée', 'runbook'],
      sources: [],
    },
    calls: [],
    targetRoles: ['direction', 'tech', 'hr_dpo'],
    updatedAt: '2026-12-01T14:00:00.000Z',
    validatedAt: '9 nov. 2026',
    validatedBy: DIRECTION_OWNER,
  },
  {
    id: 'proc-rgpd-03',
    parentId: SEED_ROOT_PROCESS_ID,
    title: 'Partage de fichiers contenant des données clients',
    department: 'Conformité & RGPD',
    summary:
      'Définit les règles d’anonymisation et de durée de conservation avant tout dépôt sur Drive/SharePoint ou envoi par e-mail.',
    trigger:
      'Avant tout export, dépôt sur Drive/SharePoint ou envoi par e-mail d’un fichier contenant des données clients ou personnelles',
    owner: DPO_OWNER,
    status: 'draft',
    version: 0,
    sourceKind: 'microsoft',
    sourceLabel: 'Proposition IA · SharePoint Conformité & e-mails DPO',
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
        signal: 'Coordonnées personnelles dans un export client partagé',
      },
      {
        id: 'r-rgpd-2',
        text: 'Les CV des candidats non retenus ne doivent pas être conservés plus de 2 ans sans accord exprès (CNIL).',
        severity: 'critical',
        signal: 'Horodatage du signalement d’incident au DPO',
      },
    ],
    appliesTo: {
      description: 'Couvre l’export, le partage et la conservation des fichiers contenant des données clients ou personnelles.',
      keywords: ['export', 'anonymisation', 'données clients', 'données personnelles', 'sharepoint', 'conservation', 'dpo'],
      sources: [],
    },
    calls: [],
    targetRoles: ['direction', 'hr_dpo'],
    updatedAt: '2026-12-05T09:10:00.000Z',
  },
];

const RAW_SEED_ALERTS: AlertInput[] = [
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
    readBy: [],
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
    readBy: [],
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
    readBy: [],
  },
];

export const SEED_ALERTS: AlertRecord[] = RAW_SEED_ALERTS.map((alert) =>
  withRecipients(alert, SEED_ORG_MEMBERS, SEED_PROCESSES),
);

export class MemoryGovernanceStore implements GovernanceStore {
  private readonly processMap = new Map<string, ProcessRecord>();
  private readonly processVersionMap = new Map<string, ProcessVersion[]>();
  private readonly alertMap = new Map<string, AlertRecord>();
  private readonly orgMap = new Map<string, OrgMember>();

  constructor(seed = true) {
    if (seed) {
      for (const proc of SEED_PROCESSES) this.processMap.set(proc.id, structuredClone(proc));
      for (const member of SEED_ORG_MEMBERS) this.orgMap.set(member.id, structuredClone(member));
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
    this.processVersionMap.delete(id);
    return this.processMap.delete(id);
  }

  async listProcessVersions(processId: string): Promise<ProcessVersion[]> {
    return structuredClone(this.processVersionMap.get(processId) ?? []);
  }

  async saveProcessVersion(version: ProcessVersion): Promise<ProcessVersion> {
    const versions = this.processVersionMap.get(version.processId) ?? [];
    const updated = versions.filter((entry) => entry.version !== version.version);
    updated.push(structuredClone(version));
    updated.sort((a, b) => b.version - a.version);
    this.processVersionMap.set(version.processId, updated);
    return structuredClone(version);
  }

  async latestProcessVersions(): Promise<ProcessVersion[]> {
    const latest: ProcessVersion[] = [];
    for (const [version] of this.processVersionMap.values()) {
      if (version) latest.push(version);
    }
    return structuredClone(latest);
  }

  async listAlerts(): Promise<AlertRecord[]> {
    const sorted = [...this.alertMap.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((alert) => structuredClone(alert));
    if (this.orgMap.size === 0 || !sorted.some((alert) => alert.recipients.length === 0)) {
      return sorted;
    }
    const org = [...this.orgMap.values()];
    const allProcesses = [...this.processMap.values()];
    return sorted.map((alert) => ensureAlertRecipients(alert, org, allProcesses));
  }

  async getAlert(id: string): Promise<AlertRecord | null> {
    const existing = this.alertMap.get(id);
    if (!existing) return null;
    const copy = structuredClone(existing);
    if (copy.recipients.length > 0 || this.orgMap.size === 0) return copy;
    return ensureAlertRecipients(copy, [...this.orgMap.values()], [...this.processMap.values()]);
  }

  async upsertAlert(record: AlertRecord, { preserveExisting = false } = {}): Promise<AlertRecord> {
    const existing = this.alertMap.get(record.id);
    if (preserveExisting && existing) return existing;
    this.alertMap.set(record.id, structuredClone(record));
    return record;
  }

  async listOrgMembers(): Promise<OrgMember[]> {
    return [...this.orgMap.values()].map((m) => structuredClone(m));
  }

  async getOrgMember(id: string): Promise<OrgMember | null> {
    const member = this.orgMap.get(id);
    return member ? structuredClone(member) : null;
  }

  async upsertOrgMember(member: OrgMember): Promise<OrgMember> {
    this.orgMap.set(member.id, structuredClone(member));
    return member;
  }

  async replaceOrgMembers(members: OrgMember[]): Promise<OrgMember[]> {
    this.orgMap.clear();
    for (const member of members) {
      this.orgMap.set(member.id, structuredClone(member));
    }
    return this.listOrgMembers();
  }

  async close(): Promise<void> {}
}

function toProcessRecord(row: typeof processes.$inferSelect): ProcessRecord {
  return {
    id: row.id,
    title: row.title,
    department: row.department,
    summary: row.summary,
    owner: row.owner,
    status: row.status === 'validated' || row.status === 'rejected' ? row.status : 'draft',
    version: row.version ?? 0,
    sourceKind: row.sourceKind === 'microsoft' || row.sourceKind === 'report' || row.sourceKind === 'manual'
      ? row.sourceKind
      : 'google',
    sourceLabel: row.sourceLabel,
    steps: row.steps,
    rules: row.rules,
    appliesTo: row.appliesTo ?? structuredClone(EMPTY_SCOPE),
    calls: row.calls ?? [],
    targetRoles: row.targetRoles,
    updatedAt: row.updatedAt,
    ...(row.parentId != null && { parentId: row.parentId }),
    ...(row.trigger != null && { trigger: row.trigger }),
    ...(row.sourceDocumentKey != null && { sourceDocumentKey: row.sourceDocumentKey }),
    ...(row.validatedAt != null && { validatedAt: row.validatedAt }),
    ...(row.validatedBy != null && { validatedBy: row.validatedBy }),
    ...(row.rejectedAt != null && { rejectedAt: row.rejectedAt }),
    ...(row.rejectedBy != null && { rejectedBy: row.rejectedBy }),
    ...(row.rejectionReason != null && { rejectionReason: row.rejectionReason }),
  };
}

function toAlertRecord(row: typeof alerts.$inferSelect): AlertRecord {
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
    recipients: row.recipients,
    readBy: row.readBy,
    aiSummary: row.aiSummary ?? undefined,
  };
}

export class PostgresGovernanceStore implements GovernanceStore {
  private readonly db;
  private readonly readDb;
  private readonly closePools;

  constructor(databaseUrl: string, readDatabaseUrl?: string) {
    const conn = createReadWriteDb(databaseUrl, readDatabaseUrl);
    this.db = conn.db;
    this.readDb = conn.readDb;
    this.closePools = conn.close;
  }

  async listProcesses(): Promise<ProcessRecord[]> {
    const rows = await this.readDb.select().from(processes).orderBy(desc(processes.updatedAt));
    return rows.map(toProcessRecord);
  }

  async getProcess(id: string): Promise<ProcessRecord | null> {
    const [row] = await this.readDb.select().from(processes).where(eq(processes.id, id)).limit(1);
    return row ? toProcessRecord(row) : null;
  }

  async upsertProcess(record: ProcessRecord): Promise<ProcessRecord> {
    const values = {
      parentId: record.parentId ?? null,
      title: record.title,
      department: record.department,
      summary: record.summary,
      trigger: record.trigger ?? null,
      owner: record.owner,
      status: record.status,
      version: record.version,
      sourceKind: record.sourceKind,
      sourceLabel: record.sourceLabel,
      sourceDocumentKey: record.sourceDocumentKey ?? null,
      steps: record.steps,
      rules: record.rules,
      appliesTo: record.appliesTo,
      calls: record.calls,
      targetRoles: record.targetRoles,
      validatedAt: record.validatedAt ?? null,
      validatedBy: record.validatedBy ?? null,
      rejectedAt: record.rejectedAt ?? null,
      rejectedBy: record.rejectedBy ?? null,
      rejectionReason: record.rejectionReason ?? null,
      updatedAt: record.updatedAt,
    };
    await this.db.insert(processes).values({ id: record.id, ...values }).onConflictDoUpdate({
      target: processes.id,
      set: values,
    });
    return record;
  }

  async deleteProcess(id: string): Promise<boolean> {
    const deleted = await this.db.delete(processes).where(eq(processes.id, id)).returning({ id: processes.id });
    return deleted.length > 0;
  }

  async listProcessVersions(processId: string): Promise<ProcessVersion[]> {
    return this.readDb.select().from(processVersions)
      .where(eq(processVersions.processId, processId))
      .orderBy(desc(processVersions.version));
  }

  async saveProcessVersion(version: ProcessVersion): Promise<ProcessVersion> {
    const { snapshot, validatedAt, validatedBy } = version;
    await this.db.insert(processVersions).values(version).onConflictDoUpdate({
      target: [processVersions.processId, processVersions.version],
      set: { snapshot, validatedAt, validatedBy },
    });
    return version;
  }

  async latestProcessVersions(): Promise<ProcessVersion[]> {
    return this.readDb.selectDistinctOn([processVersions.processId]).from(processVersions)
      .orderBy(asc(processVersions.processId), desc(processVersions.version));
  }

  async listAlerts(): Promise<AlertRecord[]> {
    const rows = await this.readDb.select().from(alerts).orderBy(desc(alerts.createdAt));
    const mapped = rows.map(toAlertRecord);
    if (!mapped.some((alert) => alert.recipients.length === 0)) return mapped;
    const [org, allProcesses] = await Promise.all([this.listOrgMembers(), this.listProcesses()]);
    return mapped.map((alert) => ensureAlertRecipients(alert, org, allProcesses));
  }

  async getAlert(id: string): Promise<AlertRecord | null> {
    const [row] = await this.readDb.select().from(alerts).where(eq(alerts.id, id)).limit(1);
    if (!row) return null;
    const mapped = toAlertRecord(row);
    if (mapped.recipients.length > 0) return mapped;
    const [org, allProcesses] = await Promise.all([this.listOrgMembers(), this.listProcesses()]);
    return ensureAlertRecipients(mapped, org, allProcesses);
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
      recipients: record.recipients,
      readBy: record.readBy,
      aiSummary: record.aiSummary ?? null,
      createdAt: record.createdAt,
    });
    if (preserveExisting) {
      await insert.onConflictDoNothing({ target: alerts.id });
      const [existing] = await this.db.select().from(alerts).where(eq(alerts.id, record.id)).limit(1);
      return existing ? toAlertRecord(existing) : record;
    }
    await insert.onConflictDoUpdate({
      target: alerts.id,
      set: {
        status: record.status,
        severity: record.severity,
        title: record.title,
        shortContext: record.shortContext,
        relatedPerson: record.relatedPerson ?? null,
        rawExcerpt: record.rawExcerpt,
        targetRoles: record.targetRoles,
        recipients: record.recipients,
        readBy: record.readBy,
        aiSummary: record.aiSummary ?? null,
      },
    });
    return record;
  }

  async listOrgMembers(): Promise<OrgMember[]> {
    const rows = await this.readDb.select().from(orgMembers).orderBy(asc(orgMembers.id));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      department: row.department,
      managerId: row.managerId ?? undefined,
    }));
  }

  async getOrgMember(id: string): Promise<OrgMember | null> {
    const rows = await this.readDb.select().from(orgMembers).where(eq(orgMembers.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      department: row.department,
      managerId: row.managerId ?? undefined,
    };
  }

  async upsertOrgMember(member: OrgMember): Promise<OrgMember> {
    await this.db.insert(orgMembers).values({
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
      department: member.department,
      managerId: member.managerId ?? null,
    }).onConflictDoUpdate({
      target: orgMembers.id,
      set: {
        name: member.name,
        email: member.email,
        role: member.role,
        department: member.department,
        managerId: member.managerId ?? null,
      },
    });
    return member;
  }

  async replaceOrgMembers(members: OrgMember[]): Promise<OrgMember[]> {
    await this.db.transaction(async (tx) => {
      await tx.delete(orgMembers);
      if (members.length > 0) {
        await tx.insert(orgMembers).values(
          members.map((member) => ({
            id: member.id,
            name: member.name,
            email: member.email,
            role: member.role,
            department: member.department,
            managerId: member.managerId ?? null,
          })),
        );
      }
    });
    const rows = await this.db.select().from(orgMembers).orderBy(asc(orgMembers.id));
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role,
      department: row.department,
      managerId: row.managerId ?? undefined,
    }));
  }

  async close(): Promise<void> {
    await this.closePools();
  }
}
