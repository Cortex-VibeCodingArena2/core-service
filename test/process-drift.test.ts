import assert from 'node:assert/strict';
import test from 'node:test';
import { createFakeLlm } from '../src/agent/fake-llm.js';
import { createMistralClient } from '../src/agent/mistral.js';
import type { LlmChunk, LlmClient } from '../src/agent/types.js';
import { createApp, createGovernanceQueue } from '../src/app.js';
import { SEED_ORG_MEMBERS } from '../src/governance/org.js';
import { ensureAlertRecipients, resolveAlertRecipients } from '../src/governance/routing.js';
import {
  evaluateDriftWithLlm,
  evaluateIngestedEvents,
  evidenceMatchesEvent,
  explanationReliesOnMissingMention,
  isReferenceDocument,
  selectCandidateProcesses,
  selectRegexDriftProcess,
} from '../src/governance/service.js';
import {
  MemoryGovernanceStore,
  SEED_ALERTS,
  SEED_PROCESSES,
  SEED_ROOT_PROCESS_ID,
} from '../src/governance/store.js';
import type { AlertRecord, ProcessRecord } from '../src/governance/types.js';
import type { CanonicalEvent } from '../src/ingest/contract.js';
import { createIngestor } from '../src/ingest/service.js';
import { HashEmbedder } from '../src/rag/embed.js';
import { MemoryKnowledgeStore } from '../src/rag/store/memory.js';
import { event } from './helpers.js';

const TOKEN = 'x'.repeat(32);

function authHeaders(id: string, role: string) {
  return {
    'x-user-id': id,
    'x-user-email': `${id}@cortex-demo.fr`,
    'x-user-role': role,
    'content-type': 'application/json',
  };
}

// Fixtures copiées depuis le scénario de démo (indépendantes du dépôt demo-data).
const DEMO_PROCEDURE_ACHATS = event({
  source_tool: 'google_drive',
  source_id: 'mock-drive-procedure-achats-fournisseurs',
  content_type: 'doc',
  owner_user_id: 'claire',
  author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
  title: 'Procédure — achats et règlements fournisseurs',
  content:
    "Note interne Finance — Validation des factures & achats fournisseurs\nRédactrice : Claire Laurent (Directrice financière) · Applicable à tous les services\n\nDéclencheur\nToute demande d'achat de bien, licence ou prestation externe, toute réception de facture fournisseur ou toute demande de modification des coordonnées bancaires (RIB) d'un fournisseur.\n\nÉtapes du processus\n1. Demande d'achat : le demandeur formalise par écrit l'objet de la dépense, le montant estimé HT, l'échéance souhaitée et le centre de coûts auprès du pôle Finance (Claire Laurent).\n2. Devis fournisseur : collecte d'au moins un devis détaillé (deux devis comparatifs au-delà de 5 000 € HT) mentionnant la raison sociale, les prestations et le montant HT/TTC.\n3. Bon de commande : le pôle Finance établit un bon de commande numéroté (BDC-AAAA-NNN) adossé au devis retenu. Aucun bon de commande ne doit être envoyé au fournisseur avant validation.\n4. Validation avant envoi : jusqu'à 2 500 € HT, validation écrite simple de Claire Laurent (Finance). Au-delà de 2 500 € HT, aucun bon de commande ou règlement ne peut être envoyé sans double validation écrite préalable : d'abord par Claire Laurent (Finance), puis par Alexandre (Direction). Un accord oral ne constitue jamais une validation.\n5. Réception : à la livraison ou à la fin de la prestation, le demandeur confirme par écrit la conformité du service fait (bon de livraison ou validation métier).\n6. Rapprochement facture : la comptabilité réalise un contrôle trois voies entre la facture reçue, le bon de commande validé et la preuve de réception. Tout écart de montant ou de périmètre suspend la mise en paiement jusqu'à régularisation écrite.\n7. Règlement : une fois la facture rapprochée, le virement est saisi sur le RIB fournisseur vérifié et exécuté à l'échéance contractuelle (avec double validation écrite pour tout règlement supérieur à 2 500 € HT).\n\nRègle impérative — Changement de RIB fournisseur\nToute modification de RIB fournisseur doit faire l'objet d'un contre-appel téléphonique enregistré auprès du fournisseur, en utilisant exclusivement un numéro déjà connu et indépendant du message reçu (contrat initial ou standard officiel).\nLe contre-appel est consigné par écrit dans la fiche fournisseur (date, heure, interlocuteur joint, confirmation des 4 derniers chiffres de l'IBAN, ex. FR76 •••• 4821) avant toute mise à jour bancaire et avant le lancement d'un virement.\n\nExceptions et dérogations\n- Dépenses récurrentes sous contrat-cadre approuvé (loyer, hébergement cloud dans l'enveloppe votée, cotisations sociales et fiscales) : dispensées de bon de commande mensuel, mais soumises au rapprochement facture et au contrôle RIB.\n- Absence de Claire Laurent : Alexandre assure la validation jusqu'à 2 500 € HT ; au-delà de 2 500 € HT, la double validation écrite reste obligatoire avec un suppléant désigné par écrit.\n- Aucune exception ni urgence ne permet de déroger au contre-appel enregistré lors d'un changement de RIB fournisseur.",
  metadata: {
    topic: 'Achats fournisseurs',
    process: 'Validation des factures & achats fournisseurs',
    version: '2.1',
  },
});

const DEMO_DEPLOY_DOC = event({
  source_tool: 'google_drive',
  source_id: 'mock-drive-deploy-facturation',
  content_type: 'doc',
  owner_user_id: 'thomas',
  author: { id: 'thomas', name: 'Thomas Bernard', email: 'thomas@cortex-demo.fr', role: 'tech', service: 'Tech' },
  title: 'Procédure de déploiement — service de facturation',
  content:
    "Procédure de déploiement du service de facturation :\n1. Valider les tests d'intégration et migrations SQL sur staging.\n2. Lancer le pipeline CI/CD sur develop.\n3. Vérifier /readyz et les webhooks SEPA avec l'équipe Tech (Thomas).",
  metadata: { topic: 'Facturation' },
});

const DEMO_SEPA_RUNBOOK = event({
  source_tool: 'google_drive',
  source_id: 'mock-drive-sepa-runbook',
  content_type: 'doc',
  owner_user_id: 'marc',
  author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@cortex-demo.fr', role: 'tech', service: 'Tech' },
  title: 'Facturation SEPA — runbook technique (Marc Lefèvre)',
  content:
    'Documentation technique sur la facturation SEPA :\n- Génération des mandats XML ISO 20022\n- Réconciliation des R-transactions\n- Relance du worker sepa-settlement\nConstat bus factor : 96 % des tickets SEPA sont traités par Marc Lefèvre (absent la semaine prochaine).',
  metadata: { topic: 'Facturation SEPA', bus_factor_pct: 96 },
});

const DEMO_MAILS: Record<string, CanonicalEvent> = {
  'bdc-4200-demande': event({
    source_tool: 'gmail',
    source_id: 'bdc-4200-demande',
    content_type: 'message',
    owner_user_id: 'camille',
    author: { id: 'camille', name: 'Camille Petit', email: 'camille@cortex-demo.fr', role: 'dpo', service: 'RH / Juridique' },
    title: 'Validation BDC-2026-041 — Studio Lumière Conseil (4 200 € HT)',
    content:
      "Bonjour Claire, bonjour Alexandre,\n\nJe soumets à votre double validation écrite le bon de commande BDC-2026-041 préparé avec Finance, d'un montant de 4 200 € HT auprès de Studio Lumière Conseil (devis DEV-2026-184 pour la refonte de la plaquette commerciale et du kit salon).\nLe montant dépassant le seuil de 2 500 € HT, nous attendons vos deux validations écrites avant de transmettre le bon de commande au fournisseur.\n\nCamille Petit (People Ops)",
    metadata: {
      thread_id: 'mock-thread-bdc-4200',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      po_number: 'BDC-2026-041',
      amount_ht_eur: 4200,
    },
  }),
  'bdc-4200-validation-claire': event({
    source_tool: 'gmail',
    source_id: 'bdc-4200-validation-claire',
    content_type: 'message',
    owner_user_id: 'claire',
    author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
    title: 'Re: Validation BDC-2026-041 — Studio Lumière Conseil (4 200 € HT)',
    content:
      "Bonjour Camille, bonjour Alexandre,\n\nDevis conforme au budget marketing T1 et références vérifiées : bon pour accord écrit côté Finance pour le bon de commande BDC-2026-041 (4 200 € HT) au profit de Studio Lumière Conseil.\nAlexandre, je te laisse confirmer la seconde validation écrite avant l'envoi au fournisseur.\n\nClaire Laurent (Finance)",
    metadata: {
      thread_id: 'mock-thread-bdc-4200',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      po_number: 'BDC-2026-041',
      amount_ht_eur: 4200,
    },
  }),
  'bdc-4200-validation-alexandre': event({
    source_tool: 'gmail',
    source_id: 'bdc-4200-validation-alexandre',
    content_type: 'message',
    owner_user_id: 'alexandre',
    author: { id: 'alexandre', name: 'Alexandre Moreau', email: 'alexandre@cortex-demo.fr', role: 'direction', service: 'Direction' },
    title: 'Re: Validation BDC-2026-041 — Studio Lumière Conseil (4 200 € HT)',
    content:
      "Bonjour à toutes les deux,\n\nBon pour accord écrit côté Direction pour le bon de commande BDC-2026-041 de 4 200 € HT auprès de Studio Lumière Conseil.\nLa double validation écrite est complète : Claire, tu peux maintenant envoyer le bon de commande au fournisseur.\n\nAlexandre",
    metadata: {
      thread_id: 'mock-thread-bdc-4200',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      po_number: 'BDC-2026-041',
      amount_ht_eur: 4200,
    },
  }),
  'bdc-6800-envoi': event({
    source_tool: 'gmail',
    source_id: 'bdc-6800-envoi',
    content_type: 'message',
    owner_user_id: 'claire',
    author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
    title: 'TR: Bon de commande BDC-2026-044 — NovaPrint Lyon (6 800 € HT)',
    content:
      "Pour suivi Direction — copie du bon de commande transmis à Hélène Roche (h.roche@novaprint-lyon.example) :\n\nBonjour Hélène,\n\nVeuillez trouver ci-joint notre bon de commande BDC-2026-044 d'un montant de 6 800 € HT correspondant à votre devis NP-2026-312 (supports PLV et coffrets salon).\nVous pouvez lancer la fabrication dès aujourd'hui afin de tenir la livraison de la semaine prochaine.\n\nBien cordialement,\nClaire Laurent — Finance, Cortex Demo",
    metadata: {
      thread_id: 'mock-thread-bdc-6800',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      po_number: 'BDC-2026-044',
      amount_ht_eur: 6800,
    },
  }),
  'bdc-6800-accord-oral': event({
    source_tool: 'gmail',
    source_id: 'bdc-6800-accord-oral',
    content_type: 'message',
    owner_user_id: 'claire',
    author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
    title: 'Re: Bon de commande BDC-2026-044 — NovaPrint Lyon (6 800 € HT)',
    content:
      "Bonjour Alexandre,\n\nPour suivi sur les achats de la semaine, j'ai envoyé le bon de commande BDC-2026-044 de 6 800 € HT à NovaPrint Lyon en début d'après-midi pour sécuriser leur créneau d'impression.\nJe n'ai pas attendu ta validation écrite : on s'est croisés ce matin à la machine à café et tu m'as dit OK à l'oral, donc j'ai préféré faire partir le bon de commande tout de suite vu l'échéance.\n\nClaire Laurent (Finance)",
    metadata: {
      thread_id: 'mock-thread-bdc-6800',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      po_number: 'BDC-2026-044',
      amount_ht_eur: 6800,
    },
  }),
  'rib-fournisseur-demande': event({
    source_tool: 'gmail',
    source_id: 'rib-fournisseur-demande',
    content_type: 'message',
    owner_user_id: 'claire',
    author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
    title: 'TR: Changement de coordonnées bancaires — Facture FAC-2026-1182 (Aurel Maintenance IT)',
    content:
      "Message reçu de Sandrine Bonnet (comptabilite@aurel-maintenance.example) :\n\nBonjour Claire,\n\nSuite à un changement d'établissement bancaire, merci de bien vouloir mettre à jour notre RIB fournisseur pour le règlement de la facture FAC-2026-1182 d'un montant de 1 950 € HT (contrat de maintenance postes et réseau).\n\nNouvel IBAN (extrait) : FR76 •••• 4821 — Banque Régionale de l'Est.\nPouvez-vous enregistrer ce nouveau compte et déclencher le virement aujourd'hui afin d'éviter tout décalage de trésorerie ?\n\nCordialement,\nSandrine Bonnet\nComptabilité — Aurel Maintenance IT",
    metadata: {
      thread_id: 'mock-thread-rib-aurel',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      invoice_number: 'FAC-2026-1182',
      amount_ht_eur: 1950,
    },
  }),
  'rib-fournisseur-virement': event({
    source_tool: 'gmail',
    source_id: 'rib-fournisseur-virement',
    content_type: 'message',
    owner_user_id: 'claire',
    author: { id: 'claire', name: 'Claire Laurent', email: 'claire@cortex-demo.fr', role: 'finance', service: 'Finance' },
    title: 'Re: Changement de coordonnées bancaires — Facture FAC-2026-1182 (Aurel Maintenance IT)',
    content:
      "Bonjour Alexandre,\n\nPour suivi sur le règlement d'Aurel Maintenance IT : j'ai mis à jour leur RIB fournisseur avec le nouveau compte FR76 •••• 4821 dans notre interface bancaire et je viens de lancer le virement de 1 950 € HT ce jour pour la facture FAC-2026-1182 (confirmation envoyée à Sandrine Bonnet sur comptabilite@aurel-maintenance.example).\nJe n'ai pas fait de contre-appel téléphonique comme son message provenait de leur adresse comptabilité habituelle et que l'échéance tombait aujourd'hui.\n\nClaire Laurent (Finance)",
    metadata: {
      thread_id: 'mock-thread-rib-aurel',
      topic: 'Achats fournisseurs',
      process: 'Validation des factures & achats fournisseurs',
      invoice_number: 'FAC-2026-1182',
      amount_ht_eur: 1950,
    },
  }),
  'sepa-hotfix-sans-revue': event({
    source_tool: 'gmail',
    source_id: 'sepa-hotfix-sans-revue',
    content_type: 'message',
    owner_user_id: 'marc',
    author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@cortex-demo.fr', role: 'tech', service: 'Tech' },
    title: 'Correctif poussé en prod sur la facturation SEPA',
    content:
      "Thomas,\n\nPour info, un lot de prélèvements SEPA bloquait sur le service de facturation en fin d'après-midi.\nJ'ai poussé un correctif directement en production sur la facturation ce vendredi soir à 19 h 15 sans attendre la relecture, c'était urgent pour ne pas manquer la fenêtre d'exécution bancaire.\n\nJe préparerai la note de suivi lundi matin si les lots passent normalement ce week-end.\n\nMarc Lefèvre",
    metadata: {
      topic: 'Facturation SEPA',
      process: 'Déploiement & continuité de la passerelle SEPA',
    },
  }),
};

test('isReferenceDocument identifies reference docs accurately without excluding operational messages', () => {
  assert.equal(isReferenceDocument(DEMO_PROCEDURE_ACHATS), true);
  assert.equal(isReferenceDocument(DEMO_DEPLOY_DOC), true);
  assert.equal(isReferenceDocument(DEMO_SEPA_RUNBOOK), true);

  // Insensible à la casse et aux accents + préfixes Politique / Note interne / Runbook
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'PROCEDURE_ACHATS_2026.pdf', metadata: {} })),
    true,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Politique RH interne — conservation des CV', metadata: {} })),
    true,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Note interne Finance — achats', metadata: {} })),
    true,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Runbook de reprise d’activité', metadata: {} })),
    true,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Guide achats', metadata: { process: 'Achats' } })),
    true,
  );
  // Accepte également content_type === 'document'
  assert.equal(
    isReferenceDocument({
      content_type: 'document' as CanonicalEvent['content_type'],
      title: 'Procédure interne',
      metadata: {},
    }),
    true,
  );

  // Ne doit PAS exclure les e-mails (message), même si metadata.process est présent ou le sujet mentionne Procédure/runbook
  assert.equal(isReferenceDocument(DEMO_MAILS['bdc-6800-accord-oral']!), false);
  assert.equal(isReferenceDocument(DEMO_MAILS['rib-fournisseur-virement']!), false);
  assert.equal(isReferenceDocument(DEMO_MAILS['sepa-hotfix-sans-revue']!), false);
  assert.equal(
    isReferenceDocument(event({ content_type: 'message', title: 'Procédure non suivie sur le runbook', metadata: {} })),
    false,
  );

  // Ne doit PAS exclure un doc ordinaire sans préfixe ni metadata.process
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Trésorerie et prévision financière T1', metadata: {} })),
    false,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: 'Compte-rendu commande urgente', metadata: { process: '   ' } })),
    false,
  );
  assert.equal(
    isReferenceDocument(event({ content_type: 'doc', title: null, metadata: {} })),
    false,
  );
});

test('evaluateIngestedEvents (no LLM / regex mode) detects exact demo drifts with one process per event and ignores reference docs', async () => {
  const governance = new MemoryGovernanceStore(false);
  for (const proc of SEED_PROCESSES) await governance.upsertProcess(proc);
  for (const member of SEED_ORG_MEMBERS) await governance.upsertOrgMember(member);

  await evaluateIngestedEvents({
    events: [
      DEMO_PROCEDURE_ACHATS,
      DEMO_DEPLOY_DOC,
      DEMO_SEPA_RUNBOOK,
      DEMO_MAILS['bdc-4200-demande']!,
      DEMO_MAILS['bdc-4200-validation-claire']!,
      DEMO_MAILS['bdc-4200-validation-alexandre']!,
      DEMO_MAILS['bdc-6800-envoi']!,
      DEMO_MAILS['bdc-6800-accord-oral']!,
      DEMO_MAILS['rib-fournisseur-demande']!,
      DEMO_MAILS['rib-fournisseur-virement']!,
      DEMO_MAILS['sepa-hotfix-sans-revue']!,
    ],
    governance,
  });

  const alerts = await governance.listAlerts();
  const pairs = alerts
    .map((a) => ({ id: a.id, processId: a.relatedProcessId }))
    .sort((a, b) => a.id.localeCompare(b.id));

  assert.deepEqual(pairs, [
    { id: 'alert-drift-proc-billing-01-bdc-6800-accord-oral', processId: 'proc-billing-01' },
    { id: 'alert-drift-proc-billing-01-rib-fournisseur-virement', processId: 'proc-billing-01' },
    { id: 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue', processId: 'proc-sepa-02' },
  ]);

  // L'alerte TECH (sepa-hotfix-sans-revue) ne part qu'aux personnes Tech concernées (Marc + Thomas), aucune fuite Finance/DPO
  const sepaAlert = alerts.find((a) => a.id === 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue');
  assert.ok(sepaAlert);
  assert.deepEqual([...sepaAlert.recipients].sort(), ['marc', 'thomas']);
  assert.ok(!sepaAlert.recipients.includes('claire'));
  assert.ok(!sepaAlert.recipients.includes('sophie'));
  assert.ok(!sepaAlert.recipients.includes('camille'));
  assert.ok(!sepaAlert.recipients.includes('lucas'));

  // Les alertes Finance (Claire + son manager direct Alexandre) ne fuient pas vers Tech
  for (const id of [
    'alert-drift-proc-billing-01-bdc-6800-accord-oral',
    'alert-drift-proc-billing-01-rib-fournisseur-virement',
  ]) {
    const finAlert = alerts.find((a) => a.id === id);
    assert.ok(finAlert, `${id} should exist`);
    assert.deepEqual([...finAlert.recipients].sort(), ['alexandre', 'claire']);
    assert.ok(!finAlert.recipients.includes('thomas'));
    assert.ok(!finAlert.recipients.includes('marc'));
  }
});

test('evaluateIngestedEvents skips reference documents in LLM mode too (zero LLM calls)', async () => {
  const governance = new MemoryGovernanceStore(false);
  for (const proc of SEED_PROCESSES) await governance.upsertProcess(proc);
  for (const member of SEED_ORG_MEMBERS) await governance.upsertOrgMember(member);

  let llmCalls = 0;
  const llm: LlmClient = {
    async *stream(): AsyncGenerator<LlmChunk> {
      llmCalls += 1;
      yield { type: 'text', text: JSON.stringify({ drift: true, ruleId: 'r-bill-1', explanation: 'drift' }) };
    },
  };

  await evaluateIngestedEvents({
    events: [DEMO_PROCEDURE_ACHATS, DEMO_DEPLOY_DOC, DEMO_SEPA_RUNBOOK],
    governance,
    llm,
  });

  assert.equal(llmCalls, 0);
  assert.equal((await governance.listAlerts()).length, 0);
});

test('selectRegexDriftProcess handles generic bypass phrases, cross-domain scoring, and ties deterministically', () => {
  const validated = SEED_PROCESSES.filter((p) => p.status === 'validated');

  // Variantes génériques Finance
  for (const text of [
    'Bon de commande fournisseur validé oralement pour 3 200 € HT.',
    'Facture fournisseur réglée suite à un accord oral.',
    'BDC envoyé sans attendre votre validation.',
    'Virement effectué après changement d’IBAN sans contre-appel.',
    'Nouveau RIB saisi et virement lancé sans rappeler le fournisseur.',
  ]) {
    const proc = selectRegexDriftProcess(
      event({ content_type: 'message', title: 'Suivi achat', content: text }),
      validated,
    );
    assert.equal(proc?.id, 'proc-billing-01', `expected proc-billing-01 for: ${text}`);
  }

  // Variantes génériques Tech
  for (const text of [
    'Hotfix déployé en production sans revue de code.',
    'Release poussée directement en prod sans attendre la relecture.',
  ]) {
    const proc = selectRegexDriftProcess(
      event({ content_type: 'message', title: 'Mise en prod', content: text }),
      validated,
    );
    assert.equal(proc?.id, 'proc-sepa-02', `expected proc-sepa-02 for: ${text}`);
  }

  // Compétition Tech vs Finance : un correctif en production sur le module facture est TECH (3 vs 1)
  const techWins = selectRegexDriftProcess(
    event({
      content_type: 'message',
      title: 'Correctif en production sur le module facture',
      content: 'J’ai poussé un correctif en production sans attendre la relecture pour débloquer la facture client.',
    }),
    validated,
  );
  assert.equal(techWins?.id, 'proc-sepa-02');

  // Compétition Finance vs Tech : bon de commande fournisseur 6 800 € mentionnant la prod d'impression est FINANCE (3 vs 1)
  const financeWins = selectRegexDriftProcess(
    event({
      content_type: 'message',
      title: 'Bon de commande fournisseur 6 800 €',
      content: 'J’ai envoyé le bon de commande fournisseur de 6 800 € sans validation pour lancer la prod.',
    }),
    validated,
  );
  assert.equal(financeWins?.id, 'proc-billing-01');

  // Égalité stricte Tech === Finance (1 vs 1) → aucun processus retenu (évite les faux positifs inter-département)
  const tie = selectRegexDriftProcess(
    event({
      content_type: 'message',
      title: 'Incident prod sur une facture',
      content: 'Action effectuée en prod sur une facture sans validation.',
    }),
    validated,
  );
  assert.equal(tie, null);

  // Plusieurs processus dans le même département gagnant → départage lexical puis id croissant déterministe
  const financeExpenses: ProcessRecord = {
    ...SEED_PROCESSES.find((p) => p.id === 'proc-billing-01')!,
    id: 'proc-finance-a-frais',
    title: 'Notes de frais déplacements',
    trigger: 'Lors d’un remboursement de note de frais ou de déplacement',
    steps: ['Justificatif hôtel ou train'],
    rules: [{ id: 'r-frais', text: 'Validation manager requise pour les frais de déplacement.', severity: 'warning' }],
  };
  const financeRib: ProcessRecord = {
    ...SEED_PROCESSES.find((p) => p.id === 'proc-billing-01')!,
    id: 'proc-finance-b-rib',
    title: 'Contrôle RIB & virements bancaires',
    trigger: 'Lors d’un changement de coordonnées bancaires ou de RIB fournisseur',
    steps: ['Contre-appel téléphonique avant virement'],
    rules: [{ id: 'r-rib', text: 'Contre-appel obligatoire avant tout changement de RIB et virement.', severity: 'critical' }],
  };
  assert.equal(
    selectRegexDriftProcess(DEMO_MAILS['rib-fournisseur-virement']!, [financeExpenses, financeRib])?.id,
    'proc-finance-b-rib',
  );
  // Égalité lexicale parfaite dans le même département → ordre déterministe par id croissant (indépendant de l'ordre d'entrée)
  const cloneA: ProcessRecord = { ...financeRib, id: 'proc-finance-1' };
  const cloneB: ProcessRecord = { ...financeRib, id: 'proc-finance-2' };
  assert.equal(
    selectRegexDriftProcess(DEMO_MAILS['rib-fournisseur-virement']!, [cloneB, cloneA])?.id,
    'proc-finance-1',
  );
});

test('seeded alerts have computed recipients and enforce strict routing without cross-role leakage', async () => {
  // 1. SEED_ALERTS et MemoryGovernanceStore(true) calculent recipients dès l'initialisation
  assert.equal(SEED_ALERTS.length, 3);
  for (const alert of SEED_ALERTS) {
    assert.deepEqual(
      alert.recipients,
      resolveAlertRecipients(alert, SEED_ORG_MEMBERS, SEED_PROCESSES),
      `${alert.id} should have computed recipients`,
    );
    assert.ok(alert.recipients.length > 0, `${alert.id} should have non-empty recipients`);
  }

  const governance = new MemoryGovernanceStore(true);
  const stored = await governance.listAlerts();
  const byId = new Map(stored.map((a) => [a.id, a]));
  assert.deepEqual(byId.get('alert-proc-01')?.recipients, ['claire']);
  assert.deepEqual(byId.get('alert-legal-02')?.recipients, ['camille']);
  assert.deepEqual([...(byId.get('alert-know-03')?.recipients ?? [])].sort(), ['camille', 'marc', 'thomas']);

  // 2. Visibilité HTTP cohérente avec les règles de routage (pas de fuite vers lucas ni sophie)
  const app = createApp({ internalToken: TOKEN, governance });
  const idsFor = async (id: string, role: string) => {
    const res = await app.request('/alerts', { headers: authHeaders(id, role) });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { alerts: Array<{ id: string }> };
    return body.alerts.map((a) => a.id).sort();
  };

  assert.deepEqual(await idsFor('alexandre', 'direction'), ['alert-know-03', 'alert-legal-02', 'alert-proc-01']);
  assert.deepEqual(await idsFor('claire', 'finance'), ['alert-proc-01']);
  assert.deepEqual(await idsFor('camille', 'dpo'), ['alert-know-03', 'alert-legal-02']);
  assert.deepEqual(await idsFor('thomas', 'tech'), ['alert-know-03']);
  assert.deepEqual(await idsFor('marc', 'tech'), ['alert-know-03']);
  assert.deepEqual(await idsFor('lucas', 'tech'), []);
  assert.deepEqual(await idsFor('sophie', 'finance'), []);

  // 3. Hydratation à la lecture (ex. alerte pré-chargée en base avec recipients: [])
  const emptyRecipientStore = new MemoryGovernanceStore(false);
  for (const proc of SEED_PROCESSES) await emptyRecipientStore.upsertProcess(proc);
  for (const member of SEED_ORG_MEMBERS) await emptyRecipientStore.upsertOrgMember(member);
  const legacySeedAlert: AlertRecord = {
    ...SEED_ALERTS[2]!,
    id: 'alert-legacy-know',
    recipients: [],
  };
  await emptyRecipientStore.upsertAlert(legacySeedAlert);

  const hydratedOne = await emptyRecipientStore.getAlert('alert-legacy-know');
  assert.deepEqual([...(hydratedOne?.recipients ?? [])].sort(), ['camille', 'marc', 'thomas']);
  const hydratedAll = await emptyRecipientStore.listAlerts();
  assert.deepEqual([...(hydratedAll[0]?.recipients ?? [])].sort(), ['camille', 'marc', 'thomas']);

  // 4. ensureAlertRecipients préserve les recipients existants et gère un organigramme vide sans erreur
  const alreadyRouted: AlertRecord = { ...legacySeedAlert, recipients: ['thomas'] };
  assert.deepEqual(
    ensureAlertRecipients(alreadyRouted, SEED_ORG_MEMBERS, SEED_PROCESSES).recipients,
    ['thomas'],
  );
  assert.deepEqual(ensureAlertRecipients(legacySeedAlert, [], SEED_PROCESSES).recipients, []);
});

async function makeSeededGovernanceStore(): Promise<MemoryGovernanceStore> {
  const governance = new MemoryGovernanceStore(false);
  for (const proc of SEED_PROCESSES) await governance.upsertProcess(proc);
  for (const member of SEED_ORG_MEMBERS) await governance.upsertOrgMember(member);
  return governance;
}

function captureLlm(
  responder: (args: { system: string; user: string; callIndex: number }) => string | Promise<string>,
): { llm: LlmClient; calls: Array<{ system: string; user: string }> } {
  const calls: Array<{ system: string; user: string }> = [];
  const llm: LlmClient = {
    async *stream(request): AsyncGenerator<LlmChunk> {
      const system = request.messages.find((m) => m.role === 'system')?.content ?? '';
      const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
      const callIndex = calls.length;
      calls.push({ system, user });
      const text = await responder({ system, user, callIndex });
      yield { type: 'text', text };
    },
  };
  return { llm, calls };
}

test('selectCandidateProcesses excludes proc-company-00 whenever a department process matches, and returns [] when nothing matches', () => {
  const validated = SEED_PROCESSES.filter((p) => p.status === 'validated');

  // Finance : proc-billing-01 matche → proc-company-00 est exclue
  const finCandidates = selectCandidateProcesses(DEMO_MAILS['bdc-6800-accord-oral']!, validated, 3);
  assert.ok(finCandidates.some((p) => p.id === 'proc-billing-01'));
  assert.ok(!finCandidates.some((p) => p.id === SEED_ROOT_PROCESS_ID));

  // Tech : proc-sepa-02 matche (et proc-billing-01 via "facturation") → proc-company-00 est exclue
  const techCandidates = selectCandidateProcesses(DEMO_MAILS['sepa-hotfix-sans-revue']!, validated, 3);
  assert.equal(techCandidates[0]?.id, 'proc-sepa-02');
  assert.ok(!techCandidates.some((p) => p.id === SEED_ROOT_PROCESS_ID));

  // Aucun processus de département ne matche (proc-rgpd-03 est encore draft), seule la charte générale matche
  const rgpdEvent = event({
    content_type: 'message',
    title: 'Traitement de données personnelles RH',
    content: 'Question sur la conservation RGPD et la minimisation des données personnelles.',
  });
  const generalOnly = selectCandidateProcesses(rgpdEvent, validated, 3);
  assert.deepEqual(generalOnly.map((p) => p.id), [SEED_ROOT_PROCESS_ID]);

  // Aucun candidat ne matche → []
  const unrelated = event({
    content_type: 'message',
    title: 'Déjeuner jeudi',
    content: 'Qui vient manger des pâtes à midi au bistrot du coin ?',
  });
  assert.deepEqual(selectCandidateProcesses(unrelated, validated, 3), []);
});

test('LLM drift evaluation: strict prompt, single call per event, general charter skipped when dept matches, zero calls when no candidate matches', async () => {
  const governance = await makeSeededGovernanceStore();
  const unrelated = event({
    source_tool: 'gmail',
    source_id: 'msg-lunch',
    content_type: 'message',
    owner_user_id: 'marc',
    // Sans service : le service de l'auteur compte dans la présélection (develop), on isole le contenu.
    author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@cortex-demo.fr', role: 'tech', service: null },
    title: 'Déjeuner vendredi',
    content: 'On va à la pizzeria à 12h30 ?',
  });

  const { llm, calls } = captureLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-sepa-02',
      ruleId: 'r-sepa-1',
      evidence: 'poussé un correctif directement en production sur la facturation ce vendredi soir à 19 h 15 sans attendre la relecture',
      explanation: 'Correctif SEPA poussé en production sans relecture préalable.',
    }),
  );

  // sepa-hotfix-sans-revue matche 2 processus de département (proc-sepa-02 + proc-billing-01), unrelated matche 0
  await evaluateIngestedEvents({
    events: [DEMO_MAILS['sepa-hotfix-sans-revue']!, unrelated],
    governance,
    llm,
  });

  // 1 seul appel LLM pour l'événement qui matche (0 pour unrelated)
  assert.equal(calls.length, 1);
  // Le prompt système contient les consignes strictes en français
  assert.match(calls[0]!.system, /absence de mention/i);
  assert.match(calls[0]!.system, /en cas de doute/i);
  assert.match(calls[0]!.system, /evidence/i);
  // Le prompt utilisateur regroupe les candidats départementaux sans inclure la charte générale proc-company-00
  assert.match(calls[0]!.user, /proc-sepa-02/);
  assert.match(calls[0]!.user, /proc-billing-01/);
  assert.doesNotMatch(calls[0]!.user, /proc-company-00/);

  // Au plus 1 alerte produite pour l'événement, rattachée au bon processus avec citation dans shortContext
  const alerts = await governance.listAlerts();
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.id, 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue');
  assert.equal(alerts[0]?.relatedProcessId, 'proc-sepa-02');
  assert.equal(alerts[0]?.severity, 'critical');
  assert.match(alerts[0]?.shortContext ?? '', /sans attendre la relecture/);
  assert.deepEqual([...(alerts[0]?.recipients ?? [])].sort(), ['marc', 'thomas']);
});

test('LLM drift guardrails reject missing/hallucinated evidence, unknown processId/ruleId, cross-process ruleId, and absence-of-mention claims without regex fallback', async () => {
  // 1. Absence de mention (LLM strict répond drift: false) → pas d'alerte
  const absenceEvents = [
    event({
      source_tool: 'gmail',
      source_id: 'msg-42-eur',
      content_type: 'message',
      owner_user_id: 'claire',
      title: 'Achat fournitures bureau (42 € HT)',
      content: 'J’ai acheté des ramettes de papier et stylos pour 42 € HT auprès du fournisseur habituel.',
    }),
    event({
      source_tool: 'gmail',
      source_id: 'msg-pg17',
      content_type: 'message',
      owner_user_id: 'thomas',
      title: 'Planning bascule Postgres 17',
      content: 'Nous planifions la bascule Postgres 17 sur le serveur de staging mardi prochain.',
    }),
    DEMO_MAILS['bdc-4200-demande']!,
    DEMO_MAILS['bdc-4200-validation-claire']!,
    DEMO_MAILS['bdc-4200-validation-alexandre']!,
  ];
  const govAbsence = await makeSeededGovernanceStore();
  const llmNoDrift = captureLlm(() =>
    JSON.stringify({
      drift: false,
      processId: null,
      ruleId: null,
      evidence: null,
      explanation: 'Aucune contradiction explicite avec une règle validée.',
    }),
  );
  await evaluateIngestedEvents({ events: absenceEvents, governance: govAbsence, llm: llmNoDrift.llm });
  assert.equal((await govAbsence.listAlerts()).length, 0);

  // 2. Evidence absente du titre/contenu (ex. hallucination "sans mention explicite...") → rejetée, même sur un mail contenant un motif regex
  const govBadEvidence = await makeSeededGovernanceStore();
  const llmHallucinatedEvidence = captureLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-billing-01',
      ruleId: 'r-bill-1',
      evidence: 'sans mention explicite de double validation écrite',
      explanation: 'Engagement sans mention de validation.',
    }),
  );
  await evaluateIngestedEvents({
    events: [DEMO_MAILS['bdc-6800-accord-oral']!],
    governance: govBadEvidence,
    llm: llmHallucinatedEvidence.llm,
  });
  assert.equal((await govBadEvidence.listAlerts()).length, 0);

  // 3. Evidence vide ou null → rejetée
  const govNullEvidence = await makeSeededGovernanceStore();
  const llmNullEvidence = captureLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-billing-01',
      ruleId: 'r-bill-1',
      evidence: null,
      explanation: 'Écart sans citation.',
    }),
  );
  await evaluateIngestedEvents({
    events: [DEMO_MAILS['bdc-6800-accord-oral']!],
    governance: govNullEvidence,
    llm: llmNullEvidence.llm,
  });
  assert.equal((await govNullEvidence.listAlerts()).length, 0);

  // 4. processId inconnu ou hors candidats (ex. proc-company-00 alors que seul proc-billing-01 était candidat) → rejeté
  for (const badProcessId of ['proc-inconnu', SEED_ROOT_PROCESS_ID, null]) {
    const govBadProc = await makeSeededGovernanceStore();
    const llmBadProc = captureLlm(() =>
      JSON.stringify({
        drift: true,
        processId: badProcessId,
        ruleId: badProcessId === SEED_ROOT_PROCESS_ID ? 'r-corp-1' : 'r-bill-1',
        evidence: "tu m'as dit OK à l'oral",
        explanation: 'Processus hors liste candidate.',
      }),
    );
    await evaluateIngestedEvents({
      events: [DEMO_MAILS['bdc-6800-accord-oral']!],
      governance: govBadProc,
      llm: llmBadProc.llm,
    });
    assert.equal(
      (await govBadProc.listAlerts()).length,
      0,
      `processId=${String(badProcessId)} must be rejected`,
    );
  }

  // 5. ruleId inconnu ou appartenant à un AUTRE processus candidat → rejeté
  for (const badRuleId of ['r-inconnue', 'r-bill-1', null]) {
    const govBadRule = await makeSeededGovernanceStore();
    const llmBadRule = captureLlm(() =>
      JSON.stringify({
        drift: true,
        processId: 'proc-sepa-02',
        ruleId: badRuleId,
        evidence: 'sans attendre la relecture',
        explanation: 'Règle invalide pour proc-sepa-02.',
      }),
    );
    await evaluateIngestedEvents({
      events: [DEMO_MAILS['sepa-hotfix-sans-revue']!],
      governance: govBadRule,
      llm: llmBadRule.llm,
    });
    assert.equal(
      (await govBadRule.listAlerts()).length,
      0,
      `ruleId=${String(badRuleId)} must be rejected for proc-sepa-02`,
    );
  }
});

test('evidenceMatchesEvent normalizes case, whitespace, typographic quotes/apostrophes, and matches title or content', () => {
  const evt = event({
    title: 'Correctif poussé en prod — Facturation SEPA',
    content: "J'ai dit « OK   à\u00A0l'oral »\npour le BDC 6\u00A0800 € HT.",
  });

  // Casse + apostrophes typographiques + espaces compressés + guillemets unifiés
  assert.equal(evidenceMatchesEvent('« ok à l’oral »', evt), true);
  assert.equal(evidenceMatchesEvent('«\t ok à l’oral\n\u00A0»', evt), true);
  assert.equal(evidenceMatchesEvent('“OK à l’oral”', evt), true);
  assert.equal(evidenceMatchesEvent('ok à l’oral', evt), true);
  assert.equal(evidenceMatchesEvent('pour le bdc 6 800 € ht', evt), true);
  // Citation issue du titre
  assert.equal(evidenceMatchesEvent('correctif poussé en prod', evt), true);
  // Citation absente ou trop courte
  assert.equal(evidenceMatchesEvent('sans mention explicite de validation', evt), false);
  assert.equal(evidenceMatchesEvent('   ', evt), false);
  assert.equal(evidenceMatchesEvent('""', evt), false);
});

test('LLM drift positive cases: detects the exact 3 demo drifts with right processes and ignores compliant BDC-2026-041 and neutral mails', async () => {
  const governance = await makeSeededGovernanceStore();

  // Faux LLM qui simule un auditeur strict fidèle au prompt : seuls les 3 écarts explicites sont signalés
  const { llm, calls } = captureLlm(({ user }) => {
    if (user.includes("OK à l'oral")) {
      return JSON.stringify({
        drift: true,
        processId: 'proc-billing-01',
        ruleId: 'r-bill-1',
        evidence: "Je n'ai pas attendu ta validation écrite : on s'est croisés ce matin à la machine à café et tu m'as dit OK à l'oral",
        explanation: 'Bon de commande de 6 800 € HT envoyé sur simple accord oral sans double validation écrite.',
      });
    }
    if (user.includes("Je n'ai pas fait de contre-appel téléphonique")) {
      return JSON.stringify({
        drift: true,
        processId: 'proc-billing-01',
        ruleId: 'r-bill-2',
        evidence: "Je n'ai pas fait de contre-appel téléphonique",
        explanation: 'Changement de RIB fournisseur appliqué et virement lancé sans contre-appel enregistré.',
      });
    }
    if (user.includes('sans attendre la relecture')) {
      return JSON.stringify({
        drift: true,
        processId: 'proc-sepa-02',
        ruleId: 'r-sepa-1',
        evidence: "J'ai poussé un correctif directement en production sur la facturation ce vendredi soir à 19 h 15 sans attendre la relecture",
        explanation: 'Correctif SEPA déployé directement en production sans revue par un pair.',
      });
    }
    return JSON.stringify({
      drift: false,
      processId: null,
      ruleId: null,
      evidence: null,
      explanation: 'Aucun écart explicite détecté.',
    });
  });

  await evaluateIngestedEvents({
    events: [
      DEMO_PROCEDURE_ACHATS,
      DEMO_DEPLOY_DOC,
      DEMO_SEPA_RUNBOOK,
      DEMO_MAILS['bdc-4200-demande']!,
      DEMO_MAILS['bdc-4200-validation-claire']!,
      DEMO_MAILS['bdc-4200-validation-alexandre']!,
      DEMO_MAILS['bdc-6800-envoi']!,
      DEMO_MAILS['bdc-6800-accord-oral']!,
      DEMO_MAILS['rib-fournisseur-demande']!,
      DEMO_MAILS['rib-fournisseur-virement']!,
      DEMO_MAILS['sepa-hotfix-sans-revue']!,
    ],
    governance,
    llm,
  });

  // 8 mails opérationnels évalués chacun en 1 seul appel (3 docs de référence ignorés)
  assert.equal(calls.length, 8);
  for (const call of calls) {
    assert.doesNotMatch(call.user, /proc-company-00/, 'proc-company-00 must not be evaluated when dept process matches');
  }

  const alerts = await governance.listAlerts();
  const summary = alerts
    .map((a) => ({
      id: a.id,
      processId: a.relatedProcessId,
      severity: a.severity,
      recipients: [...a.recipients].sort(),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  assert.deepEqual(summary, [
    {
      id: 'alert-drift-proc-billing-01-bdc-6800-accord-oral',
      processId: 'proc-billing-01',
      severity: 'critical',
      recipients: ['alexandre', 'claire'],
    },
    {
      id: 'alert-drift-proc-billing-01-rib-fournisseur-virement',
      processId: 'proc-billing-01',
      severity: 'critical',
      recipients: ['alexandre', 'claire'],
    },
    {
      id: 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue',
      processId: 'proc-sepa-02',
      severity: 'critical',
      recipients: ['marc', 'thomas'],
    },
  ]);
});

test('regex fallback on non-JSON LLM (createFakeLlm) preserves exact 3 demo drift alerts with 1 alert per event', async () => {
  const governance = await makeSeededGovernanceStore();

  await evaluateIngestedEvents({
    events: [
      DEMO_PROCEDURE_ACHATS,
      DEMO_DEPLOY_DOC,
      DEMO_SEPA_RUNBOOK,
      DEMO_MAILS['bdc-4200-demande']!,
      DEMO_MAILS['bdc-4200-validation-claire']!,
      DEMO_MAILS['bdc-4200-validation-alexandre']!,
      DEMO_MAILS['bdc-6800-envoi']!,
      DEMO_MAILS['bdc-6800-accord-oral']!,
      DEMO_MAILS['rib-fournisseur-demande']!,
      DEMO_MAILS['rib-fournisseur-virement']!,
      DEMO_MAILS['sepa-hotfix-sans-revue']!,
    ],
    governance,
    llm: createFakeLlm(),
  });

  const alerts = await governance.listAlerts();
  const pairs = alerts
    .map((a) => ({ id: a.id, processId: a.relatedProcessId }))
    .sort((a, b) => a.id.localeCompare(b.id));

  assert.deepEqual(pairs, [
    { id: 'alert-drift-proc-billing-01-bdc-6800-accord-oral', processId: 'proc-billing-01' },
    { id: 'alert-drift-proc-billing-01-rib-fournisseur-virement', processId: 'proc-billing-01' },
    { id: 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue', processId: 'proc-sepa-02' },
  ]);
});

test('evaluateDriftWithLlm returns { ok: true, drift: false } without calling LLM when candidates is empty', async () => {
  const { llm, calls } = captureLlm(() => {
    throw new Error('should not be called');
  });
  const verdict = await evaluateDriftWithLlm(llm, DEMO_MAILS['bdc-6800-accord-oral']!, []);
  assert.deepEqual(verdict, { ok: true, drift: false });
  assert.equal(calls.length, 0);
});

test('POST /internal/ingest responds immediately without waiting for LLM, runs background queue serially, logs errors, and skips unchanged events', async () => {
  const knowledgeStore = new MemoryKnowledgeStore();
  const embedder = new HashEmbedder();
  const governance = await makeSeededGovernanceStore();
  const loggedErrors: unknown[] = [];
  const governanceQueue = createGovernanceQueue((err) => loggedErrors.push(err));

  let releaseFirstCall!: () => void;
  const firstCallGate = new Promise<void>((resolve) => {
    releaseFirstCall = resolve;
  });
  let activeCalls = 0;
  let maxActiveCalls = 0;
  const evaluatedTitles: string[] = [];

  const slowLlm: LlmClient = {
    async *stream(request): AsyncGenerator<LlmChunk> {
      activeCalls += 1;
      maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
      try {
        const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
        const titleMatch = /Événement \([^)]+\) : (.+)/.exec(user);
        evaluatedTitles.push(titleMatch?.[1] ?? 'unknown');
        if (evaluatedTitles.length === 1) {
          await firstCallGate;
        } else {
          await new Promise((r) => setTimeout(r, 15));
        }

        if (user.includes("OK à l'oral")) {
          yield {
            type: 'text',
            text: JSON.stringify({
              drift: true,
              processId: 'proc-billing-01',
              ruleId: 'r-bill-1',
              evidence: "tu m'as dit OK à l'oral",
              explanation: 'Accord oral sur 6 800 € HT.',
            }),
          };
        } else if (user.includes('sans attendre la relecture')) {
          yield {
            type: 'text',
            text: JSON.stringify({
              drift: true,
              processId: 'proc-sepa-02',
              ruleId: 'r-sepa-1',
              evidence: 'sans attendre la relecture',
              explanation: 'Correctif SEPA sans relecture.',
            }),
          };
        } else {
          yield {
            type: 'text',
            text: JSON.stringify({
              drift: false,
              processId: null,
              ruleId: null,
              evidence: null,
              explanation: 'RAS',
            }),
          };
        }
      } finally {
        activeCalls -= 1;
      }
    },
  };

  const app = createApp({
    internalToken: TOKEN,
    store: knowledgeStore,
    ingest: createIngestor(knowledgeStore, embedder),
    agent: { llm: slowLlm, search: async () => [], store: knowledgeStore },
    governance,
    governanceQueue,
  });

  const postIngest = (events: CanonicalEvent[]) =>
    app.request('/internal/ingest', {
      method: 'POST',
      headers: { 'x-internal-token': TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify({ events }),
    });

  // 1. La réponse HTTP revient immédiatement alors que le LLM est encore bloqué sur firstCallGate
  const res1 = await postIngest([DEMO_MAILS['bdc-6800-accord-oral']!]);
  assert.equal(res1.status, 200);
  assert.deepEqual(await res1.json(), { accepted: 1, unchanged: 0, deleted: 0 });
  assert.equal(governanceQueue.pending, 1);
  assert.equal((await governance.listAlerts()).length, 0, 'alert must not exist yet while LLM is still blocked');

  // 2. Un second ingest arrive pendant que le premier est en cours : répond tout de suite et reste sérialisé derrière le premier
  const res2 = await postIngest([DEMO_MAILS['sepa-hotfix-sans-revue']!]);
  assert.equal(res2.status, 200);
  assert.deepEqual(await res2.json(), { accepted: 1, unchanged: 0, deleted: 0 });
  assert.equal(governanceQueue.pending, 2);

  const queueStatus = async (token = TOKEN) =>
    app.request('/internal/governance/queue', { headers: { 'x-internal-token': token } });
  const busy = await queueStatus();
  assert.equal(busy.status, 200);
  assert.deepEqual(await busy.json(), { pending: 2 });
  assert.equal((await queueStatus('wrong-token')).status, 401);

  // Libère le LLM et attend la fin de la file
  releaseFirstCall();
  await app.governanceQueue.idle();

  assert.equal(governanceQueue.pending, 0);
  assert.deepEqual(await (await queueStatus()).json(), { pending: 0 });
  assert.equal(maxActiveCalls, 1, 'governanceQueue must serialize evaluations (1 at a time)');
  assert.equal(evaluatedTitles.length, 2);
  const alertsAfterTwo = await governance.listAlerts();
  assert.deepEqual(
    alertsAfterTwo.map((a) => a.id).sort(),
    [
      'alert-drift-proc-billing-01-bdc-6800-accord-oral',
      'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue',
    ],
  );

  // 3. Resynchro d'événements inchangés → 0 nouvel appel LLM
  const callsBeforeResync = evaluatedTitles.length;
  const resUnchanged = await postIngest([
    { ...DEMO_MAILS['bdc-6800-accord-oral']!, event_id: crypto.randomUUID() },
    { ...DEMO_MAILS['sepa-hotfix-sans-revue']!, event_id: crypto.randomUUID() },
  ]);
  assert.equal(resUnchanged.status, 200);
  assert.deepEqual(await resUnchanged.json(), { accepted: 0, unchanged: 2, deleted: 0 });
  await app.governanceQueue.idle();
  assert.equal(evaluatedTitles.length, callsBeforeResync, 'unchanged events must not trigger LLM calls');

  // 4. Lot mixte (1 inchangé + 1 nouveau) → seul le nouvel événement est évalué
  const resMixed = await postIngest([
    { ...DEMO_MAILS['bdc-6800-accord-oral']!, event_id: crypto.randomUUID() },
    DEMO_MAILS['rib-fournisseur-virement']!,
  ]);
  assert.equal(resMixed.status, 200);
  assert.deepEqual(await resMixed.json(), { accepted: 1, unchanged: 1, deleted: 0 });
  await app.governanceQueue.idle();
  assert.equal(evaluatedTitles.length, callsBeforeResync + 1);
  assert.match(evaluatedTitles.at(-1) ?? '', /FAC-2026-1182/);

  // 5. Événement modifié → réévalué
  const modifiedBdc: CanonicalEvent = {
    ...DEMO_MAILS['bdc-6800-accord-oral']!,
    event_id: crypto.randomUUID(),
    timestamp: new Date(Date.now() + 60_000).toISOString(),
    content: `${DEMO_MAILS['bdc-6800-accord-oral']!.content}\nPS : mis à jour.`,
  };
  const resModified = await postIngest([modifiedBdc]);
  assert.equal(resModified.status, 200);
  assert.deepEqual(await resModified.json(), { accepted: 1, unchanged: 0, deleted: 0 });
  await app.governanceQueue.idle();
  assert.equal(evaluatedTitles.length, callsBeforeResync + 2);

  // 6. Erreur dans une tâche en file → journalisée sans bloquer la tâche suivante
  let ranAfterFailure = false;
  governanceQueue.enqueue(async () => {
    throw new Error('boom governance store');
  });
  governanceQueue.enqueue(async () => {
    ranAfterFailure = true;
  });
  await governanceQueue.idle();
  assert.equal(loggedErrors.length, 1);
  assert.match(String(loggedErrors[0]), /boom governance store/);
  assert.equal(ranAfterFailure, true);
});

test('evidenceMatchesEvent accepts quotes stitched with an ellipsis only when every fragment is in the event', () => {
  const evt = {
    title: 'Re: Changement de coordonnées bancaires',
    content:
      "J'ai mis à jour leur RIB fournisseur avec le nouveau compte FR76 •••• 4821 dans notre interface bancaire et je viens de lancer le virement de 1 950 € HT.\nJe n'ai pas fait de contre-appel téléphonique comme son message provenait de leur adresse habituelle.",
  };
  assert.equal(
    evidenceMatchesEvent("j'ai mis à jour leur RIB fournisseur avec le nouveau compte FR76 •••• 4821 dans notre interface bancaire et je viens de lancer le virement... Je n'ai pas fait de contre-appel téléphonique", evt),
    true,
  );
  assert.equal(evidenceMatchesEvent('nouveau compte FR76 •••• 4821 … pas fait de contre-appel', evt), true);
  assert.equal(evidenceMatchesEvent('nouveau compte FR76 [...] pas fait de contre-appel', evt), true);
  assert.equal(evidenceMatchesEvent(`« nouveau compte FR76 » (\t … \n) 'pas fait de contre-appel'`, evt), true);
  assert.equal(evidenceMatchesEvent('nouveau compte FR76 [....] pas fait de contre-appel', evt), false);
  assert.equal(evidenceMatchesEvent('nouveau compte FR76 ... contre-appel enregistré effectué', evt), false);
  assert.equal(evidenceMatchesEvent('...', evt), false);
  assert.equal(evidenceMatchesEvent('ab ... pas fait de contre-appel', evt), false);
});

test('explanationReliesOnMissingMention flags absence-of-mention reasoning but not explicit violations', () => {
  for (const text of [
    'Le bon de commande de 6 800 € HT a été transmis sans mention explicite de la double validation écrite.',
    'Opération critique mais ne mentionne pas de documentation partagée.',
    'Données personnelles sans mention explicite de minimisation.',
    "Le message ne précise pas qu'un contre-appel a été fait.",
    'Aucune mention de relecture.',
  ]) assert.equal(explanationReliesOnMissingMention(text), true, text);
  for (const text of [
    'Modification de RIB fournisseur sans contre-appel, ce qui contredit explicitement la règle r-bill-2.',
    "Envoi d'un bon de commande > 2 500 € HT sans double validation écrite, uniquement validé à l'oral.",
    'Correctif poussé en production sans relecture ni second approbateur.',
  ]) assert.equal(explanationReliesOnMissingMention(text), false, text);
});

test('evaluateDriftWithLlm keeps a real drift quoted with an ellipsis and rejects an absence-of-mention explanation', async () => {
  const procs = (await makeSeededGovernanceStore()).listProcesses();
  const candidates = (await procs).filter((p) => p.id === 'proc-billing-01');
  const ev = DEMO_MAILS['rib-fournisseur-virement']!;
  const stitched = captureLlm(() =>
    '```json\n' +
    JSON.stringify({
      drift: true,
      processId: 'proc-billing-01',
      ruleId: 'r-bill-2',
      evidence: "j'ai mis à jour leur RIB fournisseur ... Je n'ai pas fait de contre-appel téléphonique",
      explanation: 'Modification de RIB fournisseur sans contre-appel, contraire à la règle r-bill-2.',
    }) +
    '\n```',
  );
  const kept = await evaluateDriftWithLlm(stitched.llm, ev, candidates);
  assert.equal(kept.ok && kept.drift, true);

  const absence = captureLlm(() =>
    JSON.stringify({
      drift: true,
      processId: 'proc-billing-01',
      ruleId: 'r-bill-2',
      evidence: "j'ai mis à jour leur RIB fournisseur",
      explanation: "Le message ne mentionne pas de contre-appel enregistré.",
    }),
  );
  const rejected = await evaluateDriftWithLlm(absence.llm, ev, candidates);
  assert.deepEqual(rejected, { ok: true, drift: false });
});

// --- Clé Mistral refusée (401) : le vrai client est branché sur la détection d'écarts ---

function mistralUnauthorized() {
  const urls: string[] = [];
  const llm = createMistralClient({
    apiKey: 'cle-revoquee',
    model: 'mistral-medium-latest',
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response('{"message":"Unauthorized"}', { status: 401, headers: { 'Content-Type': 'application/json' } });
    },
    // Un 401 n'est pas réessayé : toute attente serait un bug.
    sleep: async () => { throw new Error('un 401 ne doit pas être réessayé'); },
  });
  return { llm, urls };
}

test('createMistralClient answering 401 falls back to regex: the 3 demo drifts still raise warning alerts, once per event', async () => {
  const governance = await makeSeededGovernanceStore();
  const events = [
    DEMO_PROCEDURE_ACHATS,
    DEMO_DEPLOY_DOC,
    DEMO_SEPA_RUNBOOK,
    DEMO_MAILS['bdc-4200-demande']!,
    DEMO_MAILS['bdc-4200-validation-claire']!,
    DEMO_MAILS['bdc-4200-validation-alexandre']!,
    DEMO_MAILS['bdc-6800-envoi']!,
    DEMO_MAILS['bdc-6800-accord-oral']!,
    DEMO_MAILS['rib-fournisseur-demande']!,
    DEMO_MAILS['rib-fournisseur-virement']!,
    DEMO_MAILS['sepa-hotfix-sans-revue']!,
  ];
  const { llm, urls } = mistralUnauthorized();

  await evaluateIngestedEvents({ events, governance, llm });

  const alerts = (await governance.listAlerts()).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(
    alerts.map((a) => ({ id: a.id, processId: a.relatedProcessId, severity: a.severity, kind: a.kind })),
    [
      { id: 'alert-drift-proc-billing-01-bdc-6800-accord-oral', processId: 'proc-billing-01', severity: 'warning', kind: 'process_drift' },
      { id: 'alert-drift-proc-billing-01-rib-fournisseur-virement', processId: 'proc-billing-01', severity: 'warning', kind: 'process_drift' },
      { id: 'alert-drift-proc-sepa-02-sepa-hotfix-sans-revue', processId: 'proc-sepa-02', severity: 'warning', kind: 'process_drift' },
    ],
  );
  for (const alert of alerts) {
    assert.match(alert.shortContext, /^Écart vis-à-vis de « .+ »$/, 'contexte du repli regex, sans citation du LLM');
    assert.notEqual(alert.recipients.length, 0);
  }

  // Le LLM a bien été tenté (une fois, sans réessai) pour chaque événement non-référence ayant des candidats.
  const validated = SEED_PROCESSES.filter((p) => p.status === 'validated');
  const expectedCalls = events.filter(
    (e) => !isReferenceDocument(e) && selectCandidateProcesses(e, validated, 3).length > 0,
  ).length;
  assert.ok(expectedCalls >= 3);
  assert.equal(urls.length, expectedCalls);
  assert.ok(urls.every((u) => u === 'https://api.mistral.ai/v1/chat/completions'));
});

test('LLM configured but no candidate process: the regex match is submitted to the LLM, with regex fallback on LLM failure', async () => {
  const validated = SEED_PROCESSES.filter((p) => p.status === 'validated');
  // Mot-clé « relecture » : signal Tech pour la regex, mais aucun mot de la présélection (prod, déploiement, hotfix…).
  const pageEvent = event({
    source_tool: 'gmail',
    source_id: 'msg-page-sans-relecture',
    content_type: 'message',
    owner_user_id: 'marc',
    author: { id: 'marc', name: 'Marc Lefèvre', email: 'marc.lefevre@cortex-demo.fr', role: 'tech', service: null },
    title: 'Note',
    content: 'La page a été publiée sans relecture.',
  });
  assert.equal(selectRegexDriftProcess(pageEvent, validated)?.id, 'proc-sepa-02');
  assert.deepEqual(selectCandidateProcesses(pageEvent, validated, 3), []);

  // Sans LLM : la regex signale l'événement.
  const withoutLlm = await makeSeededGovernanceStore();
  await evaluateIngestedEvents({ events: [pageEvent], governance: withoutLlm });
  assert.deepEqual((await withoutLlm.listAlerts()).map((a) => a.relatedProcessId), ['proc-sepa-02']);

  // Avec un LLM : le processus trouvé par la regex lui est soumis, et son verdict fait foi.
  const sepa = validated.find((p) => p.id === 'proc-sepa-02')!;
  const ruleId = sepa.rules[0]!.id;
  const withLlm = await makeSeededGovernanceStore();
  const scripted = captureLlm(() => JSON.stringify({ drift: true, processId: 'proc-sepa-02', ruleId, evidence: 'sans relecture', explanation: 'Publication sans relecture.' }));
  await evaluateIngestedEvents({ events: [pageEvent], governance: withLlm, llm: scripted.llm });
  assert.equal(scripted.calls.length, 1);
  assert.deepEqual((await withLlm.listAlerts()).map((a) => a.relatedProcessId), ['proc-sepa-02']);

  // Le LLM peut écarter un faux positif de la regex.
  const rejected = await makeSeededGovernanceStore();
  const noDrift = captureLlm(() => JSON.stringify({ drift: false }));
  await evaluateIngestedEvents({ events: [pageEvent], governance: rejected, llm: noDrift.llm });
  assert.equal(noDrift.calls.length, 1);
  assert.equal((await rejected.listAlerts()).length, 0);

  // Avec une clé 401 : le repli regex s'applique comme sans LLM.
  const unauthorized = mistralUnauthorized();
  const with401 = await makeSeededGovernanceStore();
  await evaluateIngestedEvents({ events: [pageEvent], governance: with401, llm: unauthorized.llm });
  assert.equal(unauthorized.urls.length, 1);
  assert.deepEqual((await with401.listAlerts()).map((a) => a.relatedProcessId), ['proc-sepa-02']);
});
