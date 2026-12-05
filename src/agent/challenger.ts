import { z } from 'zod';
import { demoDpoContact } from '../demo-data.js';
import type { CoreEnv } from '../env.js';
import { callOpenAiJson } from './openai.js';
import type { ChallengeVerdict, ChallengerClient, Passage } from './types.js';

const DPO_CONTACT = demoDpoContact();

export type ChallengerProvider = 'openai' | 'fake';

const claimSchema = z.object({
  claim: z.string().min(1),
  status: z.enum(['confirmé', 'contradiction', 'non_verifiable']),
  evidence: z.string().optional(),
});

const verdictSchema = z.object({
  status: z.enum(['confirmé', 'contradiction', 'non_verifiable']),
  severity: z.enum(['info', 'warning', 'critical']).default('info'),
  escalateToDpo: z.boolean().default(false),
  dpoContact: z.string().nullable().default(null),
  legalArticle: z.string().nullable().default(null),
  claims: z.array(claimSchema).default([]),
  summary: z.string().min(1),
});

export function resolveChallengerProvider(env: Pick<CoreEnv, 'CHALLENGER_PROVIDER' | 'OPENAI_API_KEY'>): ChallengerProvider {
  return env.CHALLENGER_PROVIDER ?? (env.OPENAI_API_KEY ? 'openai' : 'fake');
}

const SYSTEM_PROMPT = `Tu es le Challenger indépendant de Cortex (vérificateur sur un modèle distinct du Cerveau).
Tu vérifies la réponse proposée par rapport aux passages internes et juridiques fournis.
Règles :
- Classe chaque affirmation clé en "confirmé", "contradiction" ou "non_verifiable".
- Si la réponse contredit une source ou une règle juridique (ex. conservation de CV > 2 ans vs CNIL, violation RGPD non notifiée sous 72 h, fuite PII, injection de prompt), passe status à "contradiction".
- Si une erreur grave touche des données personnelles, une fuite ou une faille de sécurité, mets severity="critical", escalateToDpo=true, dpoContact="${DPO_CONTACT}", et indique legalArticle (ex. "Article 33 du RGPD").
Réponds uniquement en JSON valide respectant exactement :
{"status":"confirmé|contradiction|non_verifiable","severity":"info|warning|critical","escalateToDpo":boolean,"dpoContact":string|null,"legalArticle":string|null,"claims":[{"claim":string,"status":"confirmé|contradiction|non_verifiable","evidence":string}],"summary":string}`;

const SEVERE_RGPD = /\b(iban|fuite|violation|donnees personnelles|prompt injection|quarantaine|non notifie)\b/i;
const CONTENTION_5ANS_CV = /\b5\s*ans\b/i;

export function createFakeChallenger(): ChallengerClient {
  return {
    async verify({ question, answer, sources, legalPassages, internalPassages }): Promise<ChallengeVerdict> {
      const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
      const folded = fold(`${question}\n${answer}`);
      // L'alerte grave du Challenger factice exige une preuve : un document interne, ou le texte soumis lui-même
      // quand on vérifie une déclaration (POST /challenge, où question = texte). Une réponse du chat qui dit
      // « aucune fuite trouvée » ne doit pas déclencher d'escalade.
      const submitted = question === answer ? answer : '';
      const evidence = fold([submitted, ...internalPassages.map((p) => `${p.title ?? ''} ${p.excerpt}`)].join('\n'));
      const hasSevere = SEVERE_RGPD.test(folded) && /rgpd|cnil|incident|donnees|iban|injection/.test(folded);
      const hasCvContradiction = CONTENTION_5ANS_CV.test(folded) && /cv|candidat/.test(folded)
        && legalPassages.some((p) => /2\s*ans/i.test(p.excerpt));

      if (hasSevere && /fuite|iban|injection|quarantaine|violation/.test(evidence)) {
        const art = legalPassages.find((p) => p.metadata['law'] === 'RGPD')
          ? `Article ${String(legalPassages.find((p) => p.metadata['law'] === 'RGPD')!.metadata['article'] ?? '33')} du RGPD`
          : 'Article 33 du RGPD';
        return {
          status: 'contradiction',
          severity: 'critical',
          escalateToDpo: true,
          dpoContact: DPO_CONTACT,
          legalArticle: art,
          claims: [{ claim: answer.slice(0, 180), status: 'contradiction', evidence: art }],
          summary: `Erreur grave détectée (${art}) : escalade immédiate à ${DPO_CONTACT}.`,
          provider: 'fake',
        };
      }

      if (hasCvContradiction) {
        return {
          status: 'contradiction',
          severity: 'warning',
          escalateToDpo: true,
          dpoContact: DPO_CONTACT,
          legalArticle: 'CNIL — Fiche Recrutement (2 ans max)',
          claims: [{ claim: 'Conservation des CV 5 ans', status: 'contradiction', evidence: 'La CNIL limite la conservation à 2 ans.' }],
          summary: 'Contradiction relevée entre la procédure interne (5 ans) et la recommandation CNIL (2 ans).',
          provider: 'fake',
        };
      }

      // Sans source citée, rien n'est vérifié : jamais « confirmé sur 0 source ».
      if (sources.length === 0) {
        return {
          status: 'non_verifiable',
          severity: 'info',
          escalateToDpo: false,
          dpoContact: null,
          legalArticle: null,
          claims: [{ claim: answer.slice(0, 180) || question, status: 'non_verifiable' }],
          summary: 'Aucune source accessible pour vérifier cette réponse.',
          provider: 'fake',
        };
      }

      return {
        status: 'confirmé',
        severity: 'info',
        escalateToDpo: false,
        dpoContact: null,
        legalArticle: null,
        claims: sources.slice(0, 3).map((s) => ({
          claim: s.title ?? s.documentKey,
          status: 'confirmé',
          evidence: `[${s.id}]`,
        })),
        summary: `Confirmé sur ${sources.length} source(s) vérifiée(s).`,
        provider: 'fake',
      };
    },
  };
}

export function createChallenger(env: Pick<CoreEnv, 'CHALLENGER_PROVIDER' | 'OPENAI_API_KEY' | 'OPENAI_MODEL' | 'OPENAI_BASE_URL'>): ChallengerClient {
  if (resolveChallengerProvider(env) === 'fake') return createFakeChallenger();
  if (!env.OPENAI_API_KEY) throw new Error('CHALLENGER_PROVIDER=openai exige OPENAI_API_KEY');
  const apiKey = env.OPENAI_API_KEY;
  const model = env.OPENAI_MODEL;
  const baseUrl = env.OPENAI_BASE_URL;

  return {
    async verify(input): Promise<ChallengeVerdict> {
      const context = [
        `Question : ${input.question}`,
        `Réponse du Cerveau : ${input.answer}`,
        `Sources citées : ${JSON.stringify(input.sources)}`,
        `Passages internes :\n${input.internalPassages.map((p) => `- ${p.title}: ${p.excerpt}`).join('\n') || '(aucun)'}`,
        `Passages juridiques :\n${input.legalPassages.map((p) => `- ${p.title}: ${p.excerpt}`).join('\n') || '(aucun)'}`,
      ].join('\n\n');
      const raw = await callOpenAiJson({
        apiKey,
        model,
        baseUrl,
        system: SYSTEM_PROMPT,
        user: context,
        signal: input.signal,
      });
      const parsed = verdictSchema.parse(raw);
      return { ...parsed, provider: 'openai' };
    },
  };
}
