import { asc, desc, eq } from 'drizzle-orm';
import { createDb } from '../db/index.js';
import { alerts, orgMembers, processes, processVersions } from '../db/schema.js';
import { SEED_ORG_MEMBERS } from './org.js';
import { EMPTY_SCOPE } from './types.js';
import type { AlertRecord, GovernanceStore, OrgMember, ProcessRecord, ProcessVersion } from './types.js';

export const SEED_ROOT_PROCESS_ID = 'proc-company-00';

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
    owner: 'Alexandre Moreau',
    status: 'validated',
    version: 1,
    sourceKind: 'google',
    sourceLabel: 'Google Drive · Politique_Achats_2026.pdf + fils Gmail Finance',
    steps: [
      'Réception du devis ou de la facture sur finance@entreprise.fr et dépôt dans Drive / Achats.',
      'Vérification de la ligne budgétaire et de l’absence de doublon par le responsable de service.',
      'Double validation écrite (Manager + Direction) obligatoire pour tout montant > 2 500 € HT.',
      'Archivage du bon validé avec référence de facture avant mise en paiement.',
    ],
    rules: [
      {
        id: 'r-bill-1',
        text: 'Aucun bon de commande ou règlement > 2 500 € HT ne peut être envoyé sans double validation écrite.',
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
    validatedBy: 'Alexandre Moreau',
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
    owner: 'Camille Petit',
    status: 'validated',
    version: 1,
    sourceKind: 'report',
    sourceLabel: 'Rapport importé · Audit_Continuite_Tech_Q4.md',
    steps: [
      'Ouverture d’une fiche de changement liant le commit et le périmètre d’impact client.',
      'Revue croisée obligatoire par un second développeur avant fusion en production.',
      'Mise à jour du runbook SEPA dans l’espace partagé en cas de nouvelle variable ou dépendance.',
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
        text: 'Les procédures critiques doivent être maîtrisées par au moins deux personnes identifiées.',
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
    validatedBy: 'Alexandre Moreau',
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
    owner: 'Camille Petit',
    status: 'draft',
    version: 0,
    sourceKind: 'microsoft',
    sourceLabel: 'Proposition IA · SharePoint Conformité & e-mails DPO',
    steps: [
      'Suppression ou pseudonymisation des coordonnées personnelles avant export CSV/Excel.',
      'Restriction de l’accès au dossier cible au strict besoin métier.',
      'Purge automatique des exports temporaires sous 30 jours et des CV sous 2 ans (CNIL).',
    ],
    rules: [
      {
        id: 'r-rgpd-1',
        text: 'Interdiction de déposer un export client non anonymisé dans un dossier partagé à toute l’entreprise.',
        severity: 'critical',
        signal: 'Coordonnées personnelles dans un export client partagé',
      },
      {
        id: 'r-rgpd-2',
        text: 'Tout incident impliquant des données personnelles doit être signalé au DPO sous 24 h (délai CNIL 72 h).',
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

export const SEED_ALERTS: AlertRecord[] = [
  {
    id: 'alert-proc-01',
    kind: 'process_drift',
    severity: 'warning',
    status: 'open',
    title: 'Bon de commande envoyé sans double validation',
    shortContext: 'Écart détecté sur « Validation des factures & achats fournisseurs »',
    sourceLabel: 'Gmail · Re: Renouvellement licence CloudScale (4 800 € HT)',
    sourceTool: 'gmail',
    createdAt: '2026-12-05T09:42:00.000Z',
    relatedProcessId: 'proc-billing-01',
    relatedProcessTitle: 'Validation des factures & achats fournisseurs',
    rawExcerpt:
      '« Bonjour, je confirme l’accord pour le renouvellement annuel à 4 800 € HT, vous pouvez lancer la facturation dès cette semaine. » — envoyé sans copie ni validation écrite de la Direction.',
    targetRoles: ['direction', 'finance'],
    recipients: [],
    readBy: [],
  },
  {
    id: 'alert-legal-02',
    kind: 'legal_risk',
    severity: 'critical',
    status: 'open',
    title: 'Export clients non anonymisé sur un dossier partagé',
    shortContext: 'Risque RGPD (Art. 32 & 33) · Bloqué avant indexation',
    sourceLabel: 'Google Drive · /Exports_Partages/Clients_Novembre.csv',
    sourceTool: 'google_drive',
    createdAt: '2026-12-05T09:14:00.000Z',
    legalReference: 'RGPD Art. 32 & 33 · Minimisation & sécurité des données',
    rawExcerpt:
      'Fichier CSV contenant 142 numéros de téléphone personnels et adresses e-mail nominatives déposé dans un dossier accessible à toute l’organisation. Exclu automatiquement de la base vectorielle.',
    targetRoles: ['direction', 'hr_dpo'],
    recipients: [],
    readBy: [],
  },
  {
    id: 'alert-know-03',
    kind: 'knowledge_concentration',
    severity: 'critical',
    status: 'open',
    title: 'Connaissance critique concentrée sur une seule personne',
    shortContext: 'Marc Lefèvre détient 94 % de la documentation SEPA & facturation',
    sourceLabel: 'Analyse corpus · 17 documents techniques & runbooks',
    sourceTool: 'internal',
    createdAt: '2026-12-05T08:30:00.000Z',
    relatedPerson: 'Marc Lefèvre',
    relatedProcessId: 'proc-sepa-02',
    relatedProcessTitle: 'Déploiement & continuité de la passerelle SEPA',
    rawExcerpt:
      'Sur les 6 derniers mois, 16 des 17 documents et procédures liés au moteur de facturation récurrente et à la passerelle SEPA ont pour auteur unique Marc Lefèvre, sans binôme identifié.',
    targetRoles: ['direction', 'tech', 'hr_dpo'],
    recipients: [],
    readBy: [],
  },
];

export class MemoryGovernanceStore implements GovernanceStore {
  private readonly processMap = new Map<string, ProcessRecord>();
  private readonly processVersionMap = new Map<string, ProcessVersion[]>();
  private readonly alertMap = new Map<string, AlertRecord>();
  private readonly orgMap = new Map<string, OrgMember>();

  constructor(seed = true) {
    if (seed) {
      for (const proc of SEED_PROCESSES) this.processMap.set(proc.id, structuredClone(proc));
      for (const alert of SEED_ALERTS) this.alertMap.set(alert.id, structuredClone(alert));
      for (const member of SEED_ORG_MEMBERS) this.orgMap.set(member.id, structuredClone(member));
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
    return rows.map(toProcessRecord);
  }

  async getProcess(id: string): Promise<ProcessRecord | null> {
    const [row] = await this.db.select().from(processes).where(eq(processes.id, id)).limit(1);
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
    return this.db.select().from(processVersions)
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
    return this.db.selectDistinctOn([processVersions.processId]).from(processVersions)
      .orderBy(asc(processVersions.processId), desc(processVersions.version));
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
      recipients: row.recipients,
      readBy: row.readBy,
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
      recipients: row.recipients,
      readBy: row.readBy,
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
      recipients: record.recipients,
      readBy: record.readBy,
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

  async getOrgMember(id: string): Promise<OrgMember | null> {
    const rows = await this.db.select().from(orgMembers).where(eq(orgMembers.id, id)).limit(1);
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
    return this.listOrgMembers();
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}
