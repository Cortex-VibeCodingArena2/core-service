# core-service

> Y'a tout dedans : l'agent, son contexte, ses skills, le RAG et le cache.

Le `core-service` est le cerveau de **Cortex** (Company Brain). Cortex se branche **en surcouche** sur les outils existants de l'entreprise : elle n'a rien à migrer.

Le core-service **ne parle jamais directement à Google ni aux sites juridiques**. L'`integration-service` récupère les données, les normalise au format `CanonicalEvent` et les pousse ici. Le core travaille uniquement sur des **données locales**, organisées comme il veut, et on peut le développer sans attendre les connecteurs (mode mock).

---

## Place dans l'architecture

```
Frontend (Next.js) ──▶ api-gateway :8080 ──▶ authentication-service :3001  (Better Auth, JWKS)
                                     │
                                     ├─────▶ integration-service :3002 ──▶ Google Workspace (privé, OAuth par utilisateur)
                                     │                │                ──▶ EUR-Lex, Légifrance, CNIL (public)
                                     │                │ POST /internal/ingest
                                     ▼                ▼
                                   core-service :3003  ◀── ce repo
                                     ├─ RAG     (pgvector + recherche plein texte)
                                     ├─ Agent   (boucle unique + skills)
                                     └─ Cache   (prompt + réponses)
```

- Le core-service est **privé** : seuls la gateway et l'integration-service l'appellent.
- La gateway vérifie le JWT et transmet l'identité dans l'en-tête `x-user-id`. Le core fait confiance à cet en-tête **uniquement** parce qu'il n'est pas exposé publiquement.
- Repos liés : [`api-gateway`](https://github.com/Cortex-VibeCodingArena2/api-gateway), [`authentication-service`](https://github.com/Cortex-VibeCodingArena2/authentication-service), [`integration-service`](https://github.com/Cortex-VibeCodingArena2/integration-service).

### Deux sources, un seul format

| Source | Exemples | Visibilité |
|---|---|---|
| Google Workspace | Mails, Google Docs, fichiers Drive, événements d'agenda | `private`, `restricted` ou `domain` selon le partage |
| Textes juridiques | Articles du RGPD, de l'AI Act, du Code du travail, fiches CNIL (un événement par article) | `public` |

Le format d'entrée est le `CanonicalEvent` défini dans [`integration-service/src/canonical.ts`](https://github.com/Cortex-VibeCodingArena2/integration-service). Le contrat d'envoi est dans [`integration-service/docs/CORE_INGEST.md`](https://github.com/Cortex-VibeCodingArena2/integration-service).

---

## Qui fait quoi dans ce repo

Deux personnes travaillent en parallèle. Elles se rejoignent par **deux fonctions** seulement :

| Partie | Dossiers | Fournit à l'autre |
|---|---|---|
| **RAG** | `src/ingest/`, `src/rag/`, `src/db/` | `searchKnowledge()` |
| **Agent** | `src/agent/`, `src/skills/`, `src/cache/` | `onDocumentsChanged()` |

```ts
// src/rag/search.ts : fourni par le RAG, appelé par l'agent (outil search_knowledge)
export function searchKnowledge(input: {
  query: string;
  user: { id: string; email: string; domain: string };
  k?: number;                                       // 8 par défaut
  filters?: { connector?: string; contentType?: string[]; law?: string };
}): Promise<Passage[]>;

export type Passage = {
  documentKey: string;    // `${connector}:${source_tool}:${source_id}`
  title: string | null;
  url: string | null;
  excerpt: string;        // le chunk trouvé
  score: number;
  contentType: string;
  author: string | null;
  timestamp: string;
  metadata: Record<string, unknown>; // article, law, etc.
};

// src/cache/answers.ts : fourni par l'agent, appelé par le RAG après chaque ingestion
export function onDocumentsChanged(documentKeys: string[]): Promise<void>;
```

Tant que l'autre partie n'est pas prête, chacun utilise une version factice de ces deux fonctions.

---

## Le RAG

### 1. Réception (`POST /internal/ingest`)

Corps : `{ events: CanonicalEvent[], deleted: [...] }` (voir `CORE_INGEST.md`).

Pour chaque événement :

1. Valider avec le schéma Zod du `CanonicalEvent`. Recopier le schéma de l'integration-service dans `src/ingest/contract.ts`, en ajoutant `'regulation'` à `content_type`.
2. Calculer la clé `documentKey = connector:source_tool:source_id` et un **hash du contenu**.
3. **Même hash qu'en base** : mettre à jour seulement les permissions et les métadonnées, sans recalculer les embeddings (c'est là qu'on économise).
4. **Nouveau ou modifié** : redécouper, revectoriser, remplacer les anciens chunks.
5. **Supprimé** : supprimer le document et ses chunks.
6. À la fin du lot : `onDocumentsChanged(clés modifiées ou supprimées)`.

Les événements Google ont un `event_id` par utilisateur : le même Google Doc vu par deux personnes arrive deux fois. On indexe **une seule fois** par `documentKey`, et on fusionne les permissions (union des `read_emails` et `read_users`).

### 2. Découpage selon le type de contenu

| `content_type` | Découpage |
|---|---|
| `regulation` | **Un chunk par article**, déjà découpé par l'ingestion. Ne pas redécouper sauf article très long, et garder `law` et `article` en métadonnées pour citer « Article 33 du RGPD ». |
| `doc` | Par titres et paragraphes, environ 500 à 800 tokens, avec un chevauchement d'environ 15 %. Préfixer chaque chunk du titre du document. |
| `message` | Un chunk par mail (le sujet en préfixe). Découper seulement s'il est long. |
| `event`, `file`, `ticket` | Un seul chunk : titre, contenu et métadonnées utiles. |

### 3. Stockage (PostgreSQL + pgvector)

```
documents  (document_key PK, connector, source_tool, source_id, title, url, content_type,
            author_email, timestamp, content_hash, visibility, read_emails text[],
            read_users text[], metadata jsonb, updated_at)
chunks     (id PK, document_key FK → documents ON DELETE CASCADE, position, text,
            embedding vector(N), tsv tsvector)
```

- `N` dépend du modèle d'embeddings (`EMBEDDING_MODEL`). Le changer impose de tout réindexer.
- Index HNSW sur `embedding`, index GIN sur `tsv` (configuration `french`).

### 4. Recherche hybride, filtrée par droits

- **Vectorielle** (sens) **+ plein texte** (mots exacts). Le plein texte est indispensable pour les références juridiques : une recherche purement vectorielle trouve mal « article 17 » ou « L1222-9 ».
- Fusion des deux classements (Reciprocal Rank Fusion), puis on garde les `k` meilleurs.
- Le **filtre de droits s'applique dans la requête SQL, avant le classement**. On ne filtre jamais après coup :

```sql
WHERE d.visibility = 'public'
   OR (d.visibility = 'domain' AND split_part(d.author_email, '@', 2) = :user_domain)
   OR :user_email = ANY (d.read_emails)
   OR :user_id    = ANY (d.read_users)
```

Un utilisateur ne reçoit donc jamais un extrait d'un document qu'il ne pourrait pas ouvrir dans Google Drive.

### 5. Citations

Chaque `Passage` porte `title`, `url` et ses métadonnées. L'agent cite ses sources à chaque réponse, et le frontend les affiche en liens cliquables.

---

## L'agent

### Un seul agent, des skills

Pas de système multi-agents. **Un agent unique** dispose de quelques outils (`search_knowledge`, `load_skill`, ...) et charge ses **skills** à la demande. Chaque skill a :

- une **description d'une ligne**, toujours présente dans le contexte ;
- un **contenu complet** (instructions, exemples, format de sortie), chargé seulement quand l'agent décide de l'utiliser.

| Skill | Rôle | Scénario de démo (mock Helios Robotics) |
|---|---|---|
| `onboarding` | Répond aux questions d'un nouvel arrivant avec sources, génère un plan d'intégration selon le poste | « Qui décide du budget ? », « Comment on déploie ? » |
| `doc-drift` | Détecte les documents obsolètes ou contradictoires | Contradiction de budget |
| `bus-factor` | Repère les savoirs détenus par une seule personne, prépare l'interview de transfert, simulateur de départ | Module de paiement (Hugo) |
| `conformite` | Croise les process internes et les textes juridiques | Incident RGPD, durée de conservation des CV |
| `tresorier` | Coûts, consommation de tokens, économies du cache, dérives | Dérive de trésorerie |
| `planification` | Détecte les tâches en double, suit la charge | Tâches en double |

Les signaux de `bus-factor` et `doc-drift` se calculent à partir des documents indexés : `author_email`, `metadata.last_modified_by`, `metadata.owners`, `timestamp`.

### Un contexte rangé du plus stable au plus variable

C'est cet ordre qui permet au cache de prompt de fonctionner :

1. Instructions système de l'agent (fixes)
2. Index des skills (descriptions d'une ligne)
3. Skills chargées pour cette conversation
4. Profil de l'utilisateur (poste, équipe)
5. Passages du RAG pour la question courante
6. Historique de conversation (résumé au-delà d'un seuil)
7. Message de l'utilisateur

### Un cache à deux niveaux

| Niveau | Quoi | Invalidation |
|---|---|---|
| **Prompt cache** | Préfixe stable du contexte (points 1 à 3), mis en cache côté fournisseur LLM | Automatique (expiration chez le fournisseur) |
| **Cache de réponses** | Réponse finale pour une question proche déjà posée, avec les mêmes droits | `onDocumentsChanged()` : à chaque modification ou suppression d'un document cité |

Le skill `tresorier` lit les compteurs du cache pour afficher les tokens et l'argent économisés.

---

## Stack

Alignée sur les autres services :

- **Node.js 22**, TypeScript strict, ESM (`module: NodeNext`)
- **Hono** + `@hono/node-server`
- **Zod** pour la validation (variables d'environnement et entrées)
- **Drizzle ORM** + **PostgreSQL** avec l'extension **pgvector**
- Fournisseur LLM et modèle d'embeddings configurables par variables d'environnement

---

## Structure prévue

```
src/
├─ index.ts               # démarrage du serveur
├─ app.ts                 # routes Hono
├─ env.ts                 # variables d'environnement (Zod)
├─ ingest/                # RAG
│  ├─ contract.ts         # schéma CanonicalEvent + IngestBatch
│  └─ handler.ts          # upsert, hash, suppressions, appel à onDocumentsChanged
├─ rag/                   # RAG
│  ├─ chunk.ts            # découpage selon content_type
│  ├─ embed.ts            # appel au modèle d'embeddings, par lots
│  └─ search.ts           # searchKnowledge : hybride + filtre de droits
├─ agent/                 # Agent
│  ├─ loop.ts             # boucle (appel LLM, outils, streaming)
│  ├─ context.ts          # assemblage du contexte
│  └─ tools.ts            # search_knowledge, load_skill, ...
├─ skills/                # Agent
│  ├─ index.ts            # registre : nom + description d'une ligne
│  └─ <nom>/SKILL.md      # contenu complet, chargé à la demande
├─ cache/                 # Agent
│  ├─ prompt.ts           # marqueurs de cache sur le préfixe stable
│  └─ answers.ts          # cache de réponses + onDocumentsChanged
└─ db/
   ├─ schema.ts
   └─ migrate.ts
```

---

## API (prévue)

**Routes utilisateur**, appelées par la gateway avec `x-user-id` :

| Méthode | Route | Rôle |
|---|---|---|
| `GET` | `/healthz` | Vivacité |
| `GET` | `/readyz` | Disponibilité (teste PostgreSQL) |
| `POST` | `/chat` | Envoie un message à l'agent ; réponse en streaming (SSE) avec sources |
| `GET` | `/insights/doc-drift` | Alertes de documents obsolètes ou contradictoires |
| `GET` | `/insights/bus-factor` | Sujets à risque (savoir concentré sur une personne) |
| `GET` | `/insights/compliance` | Écarts entre process internes et textes juridiques |
| `GET` | `/insights/costs` | Tokens consommés et économies du cache |

**Route interne**, appelée par l'integration-service avec l'en-tête `x-internal-token` :

| Méthode | Route | Rôle |
|---|---|---|
| `POST` | `/internal/ingest` | Reçoit un lot d'événements (contrat : `integration-service/docs/CORE_INGEST.md`) |

---

## Variables d'environnement (prévues)

| Variable | Description |
|---|---|
| `PORT` | Port d'écoute, `3003` par défaut |
| `DATABASE_URL` | PostgreSQL avec pgvector |
| `LLM_API_KEY` | Clé du fournisseur LLM |
| `LLM_MODEL` | Modèle utilisé par l'agent |
| `STORE` | `postgres` (défaut) ou `memory` (tests unitaires uniquement) |
| `EMBEDDING_MODEL` | Modèle d'embeddings local, `Xenova/multilingual-e5-small` par défaut ; fixe la dimension `N` des vecteurs |
| `EMBEDDING_DIM` | Dimension des vecteurs, `384` pour e5-small (doit correspondre à la migration) |
| `MODELS_DIR` | Dossier du modèle téléchargé, `.cache/models` par défaut (ignoré par git) |
| `EMBEDDING_OFFLINE` | `true` : n'utilise que le modèle déjà téléchargé, aucun accès réseau (démo) |
| `INTERNAL_TOKEN` | Secret partagé avec l'integration-service pour `/internal/*` |

Les secrets vont dans un fichier `.env` local, jamais commité. Voir `.env.example`.

---

## Démarrer (partie RAG)

```bash
npm ci                        # .npmrc : ignore-scripts=true (onnxruntime-node fonctionne sans postinstall)
docker compose up -d          # PostgreSQL 17 + pgvector sur 127.0.0.1:5433
npm run models:download       # multilingual-e5-small (~130 Mo) dans .cache/models, une seule fois
cp .env.example .env          # renseigner INTERNAL_TOKEN (32 caractères min.)
npm run dev                   # applique les migrations puis écoute sur :3003

npm test                      # tests unitaires (stockage en mémoire, embeddings factices)
npm run test:e2e              # vrai Postgres + vrai modèle + tout le RGPD (GDPR_JSON)
```

Choix d'implémentation :

- **Embeddings locaux** : `multilingual-e5-small` via transformers.js (ONNX, quantifié q8), 384 dimensions, aucun coût ni clé. Préfixes `passage: ` à l'indexation et `query: ` à la recherche (obligatoires pour e5).
- Le modèle ne lit que **512 tokens** : un article de plus de 2 000 caractères est redécoupé par paragraphes (chaque partie garde « RGPD, article N »). Le plein texte couvre toujours tout le chunk.
- Le **hash** inclut la version du découpage (`CHUNKER_VERSION`) et le modèle : les changer réindexe automatiquement au prochain envoi.
- Les droits sont stockés par propriétaire (`grants`), puis aplatis dans `visibility`, `read_emails`, `read_users` pour le filtre SQL. Un `deleted` d'un utilisateur retire seulement ses droits ; le document disparaît quand plus personne n'y a accès.
- `GET /internal/rag/stats` : nombre de documents et de chunks (route interne).

---

## Points ouverts

- **Email de l'utilisateur** : le filtre de droits a besoin de l'email et du domaine de l'utilisateur, mais la gateway ne transmet que `x-user-id` (le JWT ne contient que `sub`). Options : ajouter l'email dans le JWT et un en-tête `x-user-email` côté gateway, ou demander l'email à l'authentication-service.
- **Validation de `canonical.ts`** : l'ajout de `'regulation'` et la suppression de la troncature pour `doc` et `regulation` sont à valider avec le responsable de l'integration-service.

---

## Démarrage local

> À compléter une fois le code en place.

```bash
npm ci
cp .env.example .env   # puis remplir les valeurs
npm run db:migrate
npm run dev
```

### Essayer l'agent sans base ni clé

Sans `LLM_API_KEY`, l'agent tourne avec un modèle factice ; `RAG_MODE=fake` (défaut) sert des passages Helios en dur (`src/agent/fake-rag-data.ts`). Avec une clé Mistral dans `.env`, c'est `mistral-medium-latest` qui répond.

```bash
npm run dev
curl -N -X POST localhost:3003/chat -H 'content-type: application/json' -H 'x-user-id: alex' \
  -d '{"message":"Combien de temps on garde les CV ?"}'
curl localhost:3003/insights/costs
```

`POST /chat` accepte `{ messages: [{role, content}], skills?: string[] }` (ou `{ message }` pour un essai). Réponse SSE : des événements `delta` (`{ text }`), `tool` (`{ name, summary }`), puis `done` (`{ sources, skills, cached, usage }`). Le front renvoie `skills` au tour suivant. L'en-tête optionnel `x-user-email` passe avant les profils de démo (`src/agent/profiles.ts` : `camille`, `thomas`, `hugo`, `lea`, `sarah`, `julien`, `ines`, `alex`).

Pour avoir des données sans Google : lancer l'integration-service en mode mock (`GOOGLE_MODE=mock`, `STORE=memory`), se connecter, lancer une synchro, puis `npm run ingest:legal:snapshot` côté integration-service.
