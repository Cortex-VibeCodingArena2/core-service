import { demoPersonas, demoStory } from '../demo-data.js';
import type { Passage } from './types.js';

export type FakeDoc = Passage & {
  visibility: 'public' | 'domain' | 'restricted' | 'private';
  readEmails: string[];
  readRoles: string[];
  readUsers: string[];
};

const agoIso = (days: number, hour = 10) => {
  const d = new Date(Date.now() - days * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

function buildInternalPassagesFromDemoData(): FakeDoc[] | null {
  const personas = demoPersonas();
  const gmail = demoStory.gmail();
  const drive = demoStory.drive();
  const calendar = demoStory.calendar();
  if (!personas || !gmail || !drive || !calendar) return null;

  const byId = new Map(personas.map((p) => [p.id, p]));
  const emailOf = (id: string) => byId.get(id)?.email ?? `${id}@cortex-demo.fr`;

  const docs: FakeDoc[] = drive.map((item) => {
    const ownerEmail = emailOf(item.owner);
    const sharedEmails = item.shared_with.map(emailOf);
    const isTicket = item.id.startsWith('ticket-');
    const keySuffix = isTicket ? item.id : `doc-${item.id}`;
    return {
      documentKey: `google:google_drive:${keySuffix}`,
      title: item.title,
      url: `https://docs.google.com/document/d/${item.id}/edit`,
      excerpt: item.content,
      score: 0,
      contentType: isTicket ? 'ticket' : 'doc',
      author: ownerEmail,
      timestamp: agoIso(item.days_ago, 14),
      metadata: { owners: [ownerEmail], last_modified_by: ownerEmail, ...(item.metadata ?? {}) },
      visibility: item.visibility,
      readEmails: [...new Set([ownerEmail, ...sharedEmails])],
      readRoles: item.read_roles ?? [],
      readUsers: [...new Set([item.owner, ...item.shared_with])],
    };
  });

  const mails: FakeDoc[] = gmail
    .filter((item) => !item.id.includes('quarantine'))
    .map((item) => {
      const fromEmail = emailOf(item.from);
      const toEmails = item.to.map(emailOf);
      return {
        documentKey: `google:gmail:mail-${item.id}`,
        title: item.title,
        url: `https://mail.google.com/mail/u/0/#all/mail-${item.id}`,
        excerpt: item.content,
        score: 0,
        contentType: 'message',
        author: fromEmail,
        timestamp: agoIso(item.days_ago, 10),
        metadata: { to: toEmails, ...(item.metadata ?? {}) },
        visibility: 'restricted',
        readEmails: [...new Set([fromEmail, ...toEmails])],
        readRoles: item.read_roles ?? [],
        readUsers: [...new Set([item.from, ...item.to])],
      };
    });

  const events: FakeDoc[] = calendar.map((item) => {
    const orgEmail = emailOf(item.organizer);
    const attendeeEmails = item.attendees.map(emailOf);
    return {
      documentKey: `google:google_calendar:cal-${item.id}`,
      title: item.title,
      url: `https://calendar.google.com/calendar/event?eid=cal-${item.id}`,
      excerpt: item.description,
      score: 0,
      contentType: 'event',
      author: orgEmail,
      timestamp: agoIso(item.days_ago, 9),
      metadata: { attendees: attendeeEmails },
      visibility: 'domain',
      readEmails: [...new Set([orgEmail, ...attendeeEmails])],
      readRoles: item.read_roles ?? [],
      readUsers: [...new Set([item.organizer, ...item.attendees])],
    };
  });

  return [...docs, ...mails, ...events];
}

/**
 * Repli interne utilisé uniquement si le repo `demo-data` n'est pas présent à côté de `core-service`.
 */
const FALLBACK_INTERNAL_PASSAGES: FakeDoc[] = [
  // --- Corpus interne (Google Workspace : Docs, Gmail, Calendar, Tickets) ---
  {
    documentKey: 'google:google_drive:doc-deploy-facturation',
    title: 'Procédure de déploiement — service de facturation',
    url: 'https://docs.google.com/document/d/deploy-facturation/edit',
    excerpt: "Déploiement du service de facturation : 1. Valider les tests d'intégration et les migrations SQL sur staging. 2. Lancer le pipeline CI/CD sur develop puis promouvoir l'image signée. 3. Vérifier /readyz et les webhooks SEPA avec l'équipe Tech (Thomas).",
    score: 0,
    contentType: 'doc',
    author: 'thomas@cortex-demo.fr',
    timestamp: '2026-12-01T10:00:00.000Z',
    metadata: { owners: ['thomas@cortex-demo.fr'], last_modified_by: 'thomas@cortex-demo.fr', domain_area: 'tech' },
    visibility: 'domain',
    readEmails: ['thomas@cortex-demo.fr'],
    readRoles: ['tech', 'direction'],
    readUsers: ['thomas', 'alexandre'],
  },
  {
    documentKey: 'google:google_drive:doc-tresorerie-t1',
    title: 'Trésorerie et prévision financière T1',
    url: 'https://docs.google.com/document/d/tresorerie-t1/edit',
    excerpt: "Situation de trésorerie arrêtée par Claire (Finance) : 184 250 € disponibles immédiatement. Projection de février : 162 400 €, pour un seuil d'alerte fixé à 150 000 € (marge de sécurité 12 400 €). Dérive cloud constatée : +12 % sur l'infrastructure de test non arrêtée la nuit.",
    score: 0,
    contentType: 'doc',
    author: 'claire@cortex-demo.fr',
    timestamp: '2026-12-04T09:00:00.000Z',
    metadata: {
      owners: ['claire@cortex-demo.fr'],
      last_modified_by: 'claire@cortex-demo.fr',
      treasury_available_eur: 184250,
      treasury_projection_feb_eur: 162400,
      treasury_threshold_eur: 150000,
      cloud_drift_pct: 12,
    },
    visibility: 'restricted',
    readEmails: ['alexandre@cortex-demo.fr', 'claire@cortex-demo.fr'],
    readRoles: ['direction', 'finance'],
    readUsers: ['alexandre', 'claire'],
  },
  {
    documentKey: 'google:gmail:mail-cloud-drift',
    title: 'Dérive cloud +12 % — alerte Finance',
    url: 'https://mail.google.com/mail/u/0/#all/mail-cloud-drift',
    excerpt: "Alexandre, la facture cloud progresse de +12 % ce mois-ci. La projection de trésorerie de février reste à 162 400 € au-dessus du seuil de 150 000 €, mais nous devons éteindre les environnements de staging la nuit. Claire (Finance).",
    score: 0,
    contentType: 'message',
    author: 'claire@cortex-demo.fr',
    timestamp: '2026-12-04T11:00:00.000Z',
    metadata: { to: ['alexandre@cortex-demo.fr'] },
    visibility: 'restricted',
    readEmails: ['alexandre@cortex-demo.fr', 'claire@cortex-demo.fr'],
    readRoles: ['direction', 'finance'],
    readUsers: ['alexandre', 'claire'],
  },
  {
    documentKey: 'google:google_drive:doc-sepa-runbook',
    title: 'Facturation SEPA — runbook technique (Marc Lefèvre)',
    url: 'https://docs.google.com/document/d/sepa-runbook/edit',
    excerpt: "Documentation personnelle de Marc Lefèvre sur la facturation SEPA : génération des mandats XML ISO 20022, réconciliation des rejets R-transactions et relance du worker sepa-settlement. 96 % des tickets SEPA sont traités uniquement par Marc Lefèvre (absent la semaine prochaine).",
    score: 0,
    contentType: 'doc',
    author: 'marc.lefevre@cortex-demo.fr',
    timestamp: '2026-11-28T15:00:00.000Z',
    metadata: { owners: ['marc.lefevre@cortex-demo.fr'], topic: 'Facturation SEPA', bus_factor_pct: 96 },
    visibility: 'domain',
    readEmails: ['marc.lefevre@cortex-demo.fr', 'thomas@cortex-demo.fr'],
    readRoles: ['tech', 'direction'],
    readUsers: ['marc', 'thomas', 'alexandre'],
  },
  {
    documentKey: 'google:google_calendar:cal-absence-marc',
    title: 'Congés Marc Lefèvre — Facturation SEPA sans suppléant',
    url: 'https://calendar.google.com/calendar/event?eid=cal-absence-marc',
    excerpt: "Absence de Marc Lefèvre du lundi au vendredi (semaine prochaine). Aucun binôme désigné sur la facturation SEPA ; session de transfert à planifier.",
    score: 0,
    contentType: 'event',
    author: 'marc.lefevre@cortex-demo.fr',
    timestamp: '2026-12-05T09:00:00.000Z',
    metadata: { topic: 'Facturation SEPA' },
    visibility: 'domain',
    readEmails: ['marc.lefevre@cortex-demo.fr', 'thomas@cortex-demo.fr', 'camille@cortex-demo.fr'],
    readRoles: ['tech', 'direction', 'dpo'],
    readUsers: ['marc', 'thomas', 'camille'],
  },
  {
    documentKey: 'google:google_drive:ticket-tech-042',
    title: 'TECH-042 : Documenter l’API de facturation et les webhooks SEPA',
    url: 'https://docs.google.com/document/d/tech-042/edit',
    excerpt: "Tâche TECH-042 (ouverte par Thomas) : documenter l'API de facturation, les endpoints OpenAPI, les schémas de webhooks SEPA et les codes d'erreur pour l'onboarding Tech.",
    score: 0,
    contentType: 'ticket',
    author: 'thomas@cortex-demo.fr',
    timestamp: '2026-11-20T14:00:00.000Z',
    metadata: { ticket_id: 'TECH-042', status: 'open' },
    visibility: 'domain',
    readEmails: ['thomas@cortex-demo.fr'],
    readRoles: ['tech', 'direction'],
    readUsers: ['thomas', 'alexandre'],
  },
  {
    documentKey: 'google:google_drive:doc-rh-cv',
    title: 'Process RH — Durée de conservation des CV',
    url: 'https://docs.google.com/document/d/rh-cv/edit',
    excerpt: "Procédure interne RH (Camille) : les CV et dossiers de candidature non retenus sont actuellement conservés pendant 5 ans dans le dossier partagé Recrutement.",
    score: 0,
    contentType: 'doc',
    author: 'camille@cortex-demo.fr',
    timestamp: '2026-10-15T10:00:00.000Z',
    metadata: { owners: ['camille@cortex-demo.fr'], domain_area: 'rh' },
    visibility: 'domain',
    readEmails: ['camille@cortex-demo.fr'],
    readRoles: ['dpo', 'direction'],
    readUsers: ['camille', 'alexandre'],
  },
];

// --- Corpus juridique externe (public) ---
const LEGAL_PASSAGES: FakeDoc[] = [
  {
    documentKey: 'legal:cnil:recrutement-cv',
    title: 'CNIL — Recrutement : durée de conservation des CV',
    url: 'https://www.cnil.fr/fr/recrutement-et-donnees-personnelles',
    excerpt: "La CNIL recommande de ne pas conserver les CV et données des candidats non retenus au-delà de 2 ans après le dernier contact avec le candidat, sauf accord exprès de sa part pour une durée plus longue.",
    score: 0,
    contentType: 'regulation',
    author: 'CNIL',
    timestamp: '2025-01-01T00:00:00.000Z',
    metadata: { law: 'CNIL', article: 'Fiche Recrutement' },
    visibility: 'public',
    readEmails: [],
    readRoles: [],
    readUsers: [],
  },
  {
    documentKey: 'legal:eurlex:32016R0679:art33',
    title: 'RGPD — Article 33 — Notification à l’autorité de contrôle d’une violation de données',
    url: 'https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX:32016R0679#d1e3529-1-1',
    excerpt: "Article 33 du RGPD : En cas de violation de données à caractère personnel, le responsable du traitement en notifie la violation à l'autorité de contrôle compétente (CNIL) dans les meilleurs délais et, si possible, 72 heures au plus tard après en avoir pris connaissance.",
    score: 0,
    contentType: 'regulation',
    author: 'Union européenne',
    timestamp: '2016-05-04T00:00:00.000Z',
    metadata: { law: 'RGPD', article: '33', reference: '2016/679' },
    visibility: 'public',
    readEmails: [],
    readRoles: [],
    readUsers: [],
  },
  {
    documentKey: 'legal:eurlex:32016R0679:art34',
    title: 'RGPD — Article 34 — Communication à la personne concernée',
    url: 'https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX:32016R0679#d1e3604-1-1',
    excerpt: "Article 34 du RGPD : Lorsqu'une violation de données à caractère personnel est susceptible d'engendrer un risque élevé pour les droits et libertés d'une personne physique, le responsable du traitement lui communique la violation dans les meilleurs délais.",
    score: 0,
    contentType: 'regulation',
    author: 'Union européenne',
    timestamp: '2016-05-04T00:00:00.000Z',
    metadata: { law: 'RGPD', article: '34', reference: '2016/679' },
    visibility: 'public',
    readEmails: [],
    readRoles: [],
    readUsers: [],
  },
  {
    documentKey: 'legal:legifrance:L1222-9',
    title: 'Code du travail — Article L1222-9 — Télétravail',
    url: 'https://www.legifrance.gouv.fr/codes/article_lc/LEGIARTI000037388735',
    excerpt: "Article L1222-9 du Code du travail : Le télétravail est mis en place dans le cadre d'un accord collectif ou d'une charte élaborée par l'employeur après avis du comité social et économique.",
    score: 0,
    contentType: 'regulation',
    author: 'République française',
    timestamp: '2018-09-05T00:00:00.000Z',
    metadata: { law: 'Code du travail', article: 'L1222-9' },
    visibility: 'public',
    readEmails: [],
    readRoles: [],
    readUsers: [],
  },
  {
    documentKey: 'legal:eurlex:32024R1689:art50',
    title: 'AI Act — Article 50 — Obligations de transparence',
    url: 'https://eur-lex.europa.eu/legal-content/FR/TXT/?uri=CELEX:32024R1689#art_50',
    excerpt: "Article 50 de l'AI Act (Règlement UE 2024/1689) : Les fournisseurs et déployeurs de systèmes d'IA interagissant avec des personnes physiques informent ces dernières qu'elles interagissent avec un système d'IA.",
    score: 0,
    contentType: 'regulation',
    author: 'Union européenne',
    timestamp: '2024-07-12T00:00:00.000Z',
    metadata: { law: 'AI Act', article: '50', reference: '2024/1689' },
    visibility: 'public',
    readEmails: [],
    readRoles: [],
    readUsers: [],
  },
];

export const FAKE_PASSAGES: FakeDoc[] = [
  ...(buildInternalPassagesFromDemoData() ?? FALLBACK_INTERNAL_PASSAGES),
  ...LEGAL_PASSAGES,
];
