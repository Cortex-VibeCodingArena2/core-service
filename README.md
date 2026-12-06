# core-service

Le cerveau de Cortex : reçoit les données (`POST /internal/ingest`), les indexe dans un RAG à deux corpus et répond via un agent unique (Mistral) qui vérifie lui-même ses affirmations sur les sources (skill `verification`). Joignable uniquement par l'api-gateway, qui lui transmet l'identité (`x-user-id`, `x-user-role`, `x-user-email`).

## Lancer

```bash
npm ci                         # npm 11.21.3, déclaré dans package.json
npm run models:download        # une fois : modèle d'embeddings local (~120 Mo)
doppler run -p cortex-vibecodingarena2 -c dev_personal -- npm run dev
npm test && npm run typecheck
```

Sans clé ni base : `STORE=memory`, `LLM_PROVIDER=fake`, `RAG_MODE=fake`. Page de test locale : `http://localhost:3003/demo` (hors production).

Après la mise à jour de l’embedder `fake`, les données déjà persistées avec le modèle `hash` doivent être resynchronisées pour apparaître avec `hash-sha256` ; les vecteurs incompatibles ne sont pas mélangés.

## Variables principales

| Variable | Rôle | Défaut |
|---|---|---|
| `INTERNAL_TOKEN` | Secret partagé avec integration-service pour `/internal/*` (32 car. min.) | requis |
| `STORE` / `DATABASE_URL` | `memory` ou `postgres` (pgvector) | `postgres` |
| `RAG_MODE` | `real` ou `fake` (passages en dur pour travailler sur l'agent sans RAG ; la démo utilise `real`) | `real` |
| `EMBEDDING_PROVIDER` / `EMBEDDING_MODEL` | `local` (e5-small) ou `fake` | `local` |
| `LLM_API_KEY` / `LLM_MODEL` | Cerveau sur Mistral ; absent = LLM factice | `mistral-medium-latest` |

La liste complète et validée est dans `src/env.ts`. Les secrets viennent de Doppler, jamais d'un fichier commité.

## Routes

| Route | Rôle |
|---|---|
| `POST /chat` | Réponse en SSE : `delta`, `tool`, `done` (sources `[Sn]`, cache, coût), `error` |
| `GET /insights/treasury` | Trésorerie ; 403 hors rôles `direction` et `finance` |
| `GET /insights/bus-factor`, `/costs`, `/compliance` ; `POST /insights/deduplicate` | Données des vues du front |
| `/processes*` | Processus : brouillon IA depuis un document (texte, PDF, DOCX), affinage par consigne, validation versionnée, rejet, conflits ; réservé aux gestionnaires |
| `GET /alerts`, `PATCH /alerts/:id`, `GET /org` | Alertes routées par rôle, lu / non lu, organigramme |
| `POST /internal/ingest` | Lots de `CanonicalEvent` (200 max, idempotent), en-tête `x-internal-token` |
| `GET /internal/rag/stats`, `/healthz`, `/readyz` | Exploitation |

Contrat d'API détaillé pour le front (alertes, processus, écrans et boutons attendus, organigramme) : [docs/api-warns-processus.md](docs/api-warns-processus.md).

## Où est quoi

- `src/ingest/` : contrat `CanonicalEvent` (source de vérité : `contract.ts`) et ingestion.
- `src/rag/` : découpage par type (un passage par article de loi), embeddings, recherche hybride vecteur + plein texte (RRF), filtre de droits par document et par rôle appliqué avant le classement. Deux corpus : `internal` et `legal` (`content_type: regulation`, public).
- `src/agent/` : boucle de l'agent, outils `search_internal` / `search_legal` / `search_processes` / `load_skill`, profils, routes.
- `src/governance/` : processus (`process-routes.ts`, `processes.ts` pour l'IA, versions de référence et conflits), alertes et détection d'écarts post-ingestion (`service.ts`), organigramme et routage.
- `src/skills/<nom>/SKILL.md` : skills chargés à la demande (onboarding, doc-drift, bus-factor, conformite, tresorier, planification, verification).
- `src/cache/` : cache de prompt et cache de réponses (clé = question + droits), compteurs de coût.
- `fixtures/` : petit jeu hors ligne pour `npm run rag:demo` et les tests du core. La vraie démo ne passe pas par là : l'entreprise fictive vit dans le repo [`demo-data`](https://github.com/Cortex-VibeCodingArena2/demo-data) et arrive dans le core par integration-service (`POST /internal/ingest`), comme des données réelles.

Règles : ne jamais logguer ni commiter de secret ; tout nouveau filtre de droits doit être couvert par un test de non-fuite.
