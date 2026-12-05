# core-service

Le cerveau de Cortex : reçoit les données (`POST /internal/ingest`), les indexe dans un RAG à deux corpus et répond via un agent unique (Mistral) dont chaque réponse est vérifiée par un Challenger indépendant (OpenAI). Joignable uniquement par l'api-gateway, qui lui transmet l'identité (`x-user-id`, `x-user-role`, `x-user-email`).

## Lancer

```bash
npm ci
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
| `OPENAI_API_KEY` / `OPENAI_MODEL` | Challenger ; absent = Challenger factice | `gpt-4o-mini` |

La liste complète et validée est dans `src/env.ts`. Les secrets viennent de Doppler, jamais d'un fichier commité.

## Routes

| Route | Rôle |
|---|---|
| `POST /chat` | Réponse en SSE : `delta`, `tool`, `challenge`, `done` (sources `[Sn]`, cache, coût), `error` |
| `POST /challenge` | Vérifie un texte contre les deux corpus |
| `GET /insights/treasury` | Trésorerie ; 403 hors rôles `direction` et `finance` |
| `GET /insights/bus-factor`, `/costs`, `/compliance` ; `POST /insights/deduplicate` | Données des vues du front |
| `POST /internal/ingest` | Lots de `CanonicalEvent` (200 max, idempotent), en-tête `x-internal-token` |
| `GET /internal/rag/stats`, `/healthz`, `/readyz` | Exploitation |

## Où est quoi

- `src/ingest/` : contrat `CanonicalEvent` (source de vérité : `contract.ts`) et ingestion.
- `src/rag/` : découpage par type (un passage par article de loi), embeddings, recherche hybride vecteur + plein texte (RRF), filtre de droits par document et par rôle appliqué avant le classement. Deux corpus : `internal` et `legal` (`content_type: regulation`, public).
- `src/agent/` : boucle de l'agent, outils `search_internal` / `search_legal` / `load_skill`, profils, Challenger, routes.
- `src/skills/<nom>/SKILL.md` : skills chargés à la demande (onboarding, doc-drift, bus-factor, conformite, tresorier, planification).
- `src/cache/` : cache de prompt et cache de réponses (clé = question + droits), compteurs de coût.
- `fixtures/` : petit jeu hors ligne pour `npm run rag:demo` et les tests du core. La vraie démo ne passe pas par là : l'entreprise fictive vit dans le repo [`demo-data`](https://github.com/Cortex-VibeCodingArena2/demo-data) et arrive dans le core par integration-service (`POST /internal/ingest`), comme des données réelles.

Règles : ne jamais logguer ni commiter de secret ; tout nouveau filtre de droits doit être couvert par un test de non-fuite.
