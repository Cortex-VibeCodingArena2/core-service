# core-service

> Y'a tout dedans : l'agent, son contexte, ses skills, le RAG et le cache.

Le `core-service` est le cerveau de **Cortex** (Company Brain). Cortex se branche **en surcouche** sur les outils existants de l'entreprise (Google Workspace pour la démo, Microsoft 365 ensuite). L'entreprise n'a rien à migrer.

Le core-service **ne parle jamais directement à Google ou Microsoft**. C'est l'`ingestion-service` qui récupère les données et les pousse ici, déjà normalisées. Le core travaille uniquement sur des **données locales**, organisées comme il veut, et on peut le développer avec de fausses données sans attendre les connecteurs.

---

## Place dans l'architecture

```
Frontend (Next.js) ──▶ api-gateway :8080 ──▶ authentication-service :3001  (Better Auth, Google OAuth2, JWKS)
                                     │                    ▲
                                     │                    │ token Google (route interne)
                                     │                    │
                                     │         ingestion-service  ──▶ Google Drive / Gmail / Calendar
                                     │                    │            (Microsoft 365 plus tard)
                                     │                    │ POST /internal/ingest
                                     ▼                    ▼
                                   core-service :3002  ◀── ce repo
                                     ├─ Agent (boucle unique + skills)
                                     ├─ RAG (Postgres + pgvector)
                                     └─ Cache (prompt + réponses)
```

- Le core-service est **privé** : seuls la gateway et l'ingestion-service l'appellent.
- La gateway vérifie le JWT (EdDSA, via JWKS) et transmet l'identité dans l'en-tête `x-user-id`. Le core-service fait confiance à cet en-tête **uniquement** parce qu'il n'est pas exposé publiquement.
- Repos liés : [`api-gateway`](https://github.com/Cortex-VibeCodingArena2/api-gateway), [`authentication-service`](https://github.com/Cortex-VibeCodingArena2/authentication-service), `ingestion-service` (à créer).

### Qui fait quoi

| Service | Responsabilité |
|---|---|
| `authentication-service` | Connexion Google, stockage des tokens OAuth, fournit un access token Google à l'ingestion (route interne) |
| `ingestion-service` | Appelle Google (puis Microsoft), suit les changements, **normalise** les données et les pousse au core |
| `core-service` | Découpe, vectorise et indexe ; vide le cache ; fait tourner l'agent et ses skills |

---

## Principes de conception

### 1. Un seul agent, des skills

Pas de système multi-agents. **Un agent unique** dispose d'un petit nombre d'outils et charge ses **skills** à la demande. Chaque skill a :

- une **description d'une ligne**, toujours présente dans le contexte, pour que l'agent sache qu'elle existe ;
- un **contenu complet** (instructions, exemples, format de sortie), chargé seulement quand l'agent décide de l'utiliser.

Le prompt reste court, l'agent ne confond pas ses outils, et ajouter une capacité revient à ajouter un fichier.

| Skill | Rôle | Ancien « agent » du schéma |
|---|---|---|
| `onboarding` | Répond aux questions d'un nouvel arrivant avec sources citées, génère un plan d'intégration selon le poste | RAG / connaissance partagée |
| `doc-drift` | Détecte les docs obsolètes ou contradictoires (« la doc dit X, le code fait Y ») | Wiki qui s'écrit tout seul |
| `bus-factor` | Repère les savoirs détenus par une seule personne, prépare l'interview de transfert, simulateur de départ | Bus Factor Radar |
| `tresorier` | Coût des requêtes, consommation de tokens, économies réalisées grâce au cache | Agent trésorier |
| `planification` | Détecte les tâches en double, suit la charge des équipes | Gestion de planification |
| `support-relay` | Remonte au dev et au produit un problème récurrent vu par le support | Agents spécialisés partagés |

### 2. Un contexte construit, pas empilé

Ordre du contexte envoyé au modèle, **du plus stable au plus variable**, pour que le cache de prompt fonctionne :

1. Instructions système de l'agent (fixes)
2. Index des skills (descriptions d'une ligne)
3. Skills chargées pour cette conversation
4. Profil de l'utilisateur (poste, équipe, droits)
5. Extraits RAG pour la question courante
6. Historique de conversation (résumé au-delà d'un seuil)
7. Message de l'utilisateur

### 3. Un RAG qui cite et qui respecte les droits

- Les documents sont découpés en morceaux (chunks), vectorisés et stockés dans **pgvector**, avec leurs métadonnées : source, URL, auteurs, date de modification, **ACL**.
- L'agent appelle l'outil `search_knowledge`. Le filtrage par ACL se fait **dans la requête SQL**, avant le classement : un utilisateur ne reçoit jamais un extrait d'un document qu'il ne pourrait pas ouvrir lui-même dans Google Drive.
- Chaque réponse renvoie ses **sources** (titre, URL, extrait) pour affichage dans le frontend.

### 4. Un cache à deux niveaux

| Niveau | Quoi | Invalidation |
|---|---|---|
| **Prompt cache** | Préfixe stable du contexte (points 1 à 3 ci-dessus), mis en cache côté fournisseur LLM | Automatique (expiration du fournisseur) |
| **Cache de réponses** | Réponse finale pour une question proche déjà posée, avec les mêmes droits | **À chaque ré-indexation** d'un document cité par la réponse |

Le skill `tresorier` lit les compteurs du cache pour afficher les tokens et l'argent économisés.

### 5. L'observation du travail : contrat avec l'ingestion-service

L'ingestion-service suit les changements côté Google (Drive `changes.list`, Gmail `history.list`, toutes les 30 à 60 s) et envoie le résultat au core par **`POST /internal/ingest`**. Il n'écrit jamais directement dans la base du core : chaque service garde son schéma.

Format envoyé (à valider avec l'équipe ingestion) :

```ts
type IngestBatch = {
  docs: Doc[];
  deleted: { source: Source; externalId: string }[]; // fichiers supprimés côté Google
  events: WorkEvent[];
};

type Source = 'gdrive' | 'gmail' | 'gcalendar' | 'seed'; // 'ms-*' plus tard

type Doc = {
  source: Source;
  externalId: string;     // id Google du fichier / message
  title: string;
  text: string;           // contenu en texte brut (Google Docs exportés en text/plain)
  url: string;            // lien pour ouvrir l'original (affiché comme source)
  authors: string[];      // emails
  modifiedAt: string;     // ISO 8601
  acl: string[];          // emails ou domaines autorisés à lire le document
};

type WorkEvent = {
  who: string;            // email
  action: 'created' | 'edited' | 'commented' | 'sent' | 'replied';
  source: Source;
  externalId: string;
  at: string;             // ISO 8601
};
```

Règles :

- **Upsert idempotent** sur `(source, externalId)` : renvoyer le même document ne crée pas de doublon.
- **Suppressions** : un document listé dans `deleted` disparaît du RAG.
- **ACL obligatoires** à chaque envoi, sinon le filtrage par droits ne fonctionne plus.
- À chaque document modifié ou supprimé, le core **ré-indexe** et **vide les réponses en cache** qui le citaient.
- Les `WorkEvent` alimentent les skills `bus-factor` et `doc-drift`.

**Développer sans Google** : le script `npm run seed` envoie une fausse entreprise (source `seed`) par la même route. Le core ne fait aucune différence.

---

## Stack

Alignée sur les autres services :

- **Node.js 22**, TypeScript, ESM
- **Hono** + `@hono/node-server`
- **Zod** pour la validation (env et entrées)
- **Drizzle ORM** + **PostgreSQL** avec l'extension **pgvector**
- Fournisseur LLM et modèle d'embeddings configurables par variables d'environnement

---

## Structure prévue

```
src/
├─ index.ts               # démarrage du serveur
├─ app.ts                 # routes Hono
├─ env.ts                 # variables d'environnement (Zod)
├─ agent/
│  ├─ loop.ts             # boucle de l'agent (appel LLM, outils, streaming)
│  ├─ context.ts          # assemblage du contexte (ordre stable → variable)
│  └─ tools.ts            # search_knowledge, load_skill, ...
├─ skills/
│  ├─ index.ts            # registre : nom + description d'une ligne
│  └─ <nom>/SKILL.md      # contenu complet, chargé à la demande
├─ rag/
│  ├─ chunk.ts
│  ├─ embed.ts
│  └─ search.ts           # recherche vectorielle filtrée par ACL
├─ cache/
│  ├─ prompt.ts           # marqueurs de cache sur le préfixe stable
│  └─ answers.ts          # cache de réponses + invalidation
├─ ingest/
│  ├─ contract.ts         # schémas Zod : IngestBatch, Doc, WorkEvent
│  └─ handler.ts          # upsert, suppressions, ré-indexation, invalidation du cache
└─ db/
   ├─ schema.ts
   └─ migrate.ts
seed/
└─ acme/                  # fausse entreprise pour développer sans Google
```

---

## API (prévue)

**Routes utilisateur**, appelées par la gateway avec `x-user-id` :

| Méthode | Route | Rôle |
|---|---|---|
| `GET` | `/healthz` | Vivacité |
| `GET` | `/readyz` | Disponibilité (teste PostgreSQL) |
| `POST` | `/chat` | Envoie un message à l'agent, réponse en streaming (SSE) avec sources |
| `GET` | `/insights/doc-drift` | Alertes de docs obsolètes ou contradictoires |
| `GET` | `/insights/bus-factor` | Sujets à risque (savoir concentré sur une personne) |
| `GET` | `/insights/costs` | Tokens consommés et économies du cache |

**Routes internes**, appelées par l'ingestion-service avec l'en-tête `x-internal-token` :

| Méthode | Route | Rôle |
|---|---|---|
| `POST` | `/internal/ingest` | Reçoit un `IngestBatch` (voir le contrat plus haut) |

Le bouton « Synchroniser maintenant » de la démo appelle l'ingestion-service, pas le core.

---

## Variables d'environnement (prévues)

| Variable | Description |
|---|---|
| `PORT` | Port d'écoute, `3002` par défaut |
| `DATABASE_URL` | PostgreSQL avec pgvector |
| `LLM_API_KEY` | Clé du fournisseur LLM |
| `LLM_MODEL` | Modèle utilisé par l'agent |
| `EMBEDDING_MODEL` | Modèle d'embeddings pour le RAG |
| `INTERNAL_TOKEN` | Secret partagé avec l'ingestion-service pour `/internal/*` |

Les secrets vont dans un fichier `.env` local, jamais commité. Un `.env.example` sans valeurs sera fourni.

> **Point ouvert (côté ingestion et auth)** : les refresh tokens Google sont stockés par l'`authentication-service` (table `account`), et la route `/api/auth/get-access-token` y est désactivée. L'ingestion-service aura besoin d'une **route interne** de l'authentication-service pour obtenir un access token Google valide pour un utilisateur.

---

## Démarrage local

> À compléter une fois le code en place.

```bash
npm ci
cp .env.example .env   # puis remplir les valeurs
npm run db:migrate
npm run seed           # charge la fausse entreprise, sans Google
npm run dev
```
