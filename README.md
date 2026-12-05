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

Le contrat d’envoi est décrit dans [`integration-service/docs/CORE_INGEST.md`](https://github.com/Cortex-VibeCodingArena2/integration-service/blob/develop/docs/CORE_INGEST.md). Le connecteur Google en cours de transfert vers l’API gateway produit le même format canonique. Sa PR stocke les événements côté gateway. L’envoi des lots au core reste à câbler côté producteur. [PR du connecteur Google](https://github.com/Cortex-VibeCodingArena2/api-gateway/pull/1)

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

Les événements Google ont un `event_id` par utilisateur. Un document est indexé une seule fois par `documentKey`. Chaque propriétaire d’import a son propre instantané de droits. La suppression d’un import retire ces droits. Le contenu disparaît lorsque le dernier import est supprimé.

### 2. Découpage selon le type de contenu

| `content_type` | Découpage |
|---|---|
| `regulation` | **Un chunk par article**, déjà découpé par l'ingestion. Ne pas redécouper sauf article très long, et garder `law` et `article` en métadonnées pour citer « Article 33 du RGPD ». |
| `doc` | Par paragraphes ou mots, avec une limite de 1 500 caractères et un chevauchement de 225 caractères. Chaque passage reprend le titre. |
| `message` | Un chunk par mail (le sujet en préfixe). Découper seulement s'il est long. |
| `event`, `file`, `ticket` | Un seul chunk : titre, contenu et métadonnées utiles. |

### 3. Stockage (PostgreSQL + pgvector)

```
documents            (document_key PK, connector, source_tool, source_id, title, url,
                      content_type, author_email, author_name, timestamp, content_hash,
                      embedding_model, metadata jsonb, updated_at)
document_permissions (document_key FK, owner_user_id, visibility, domain, observed_at,
                      read_emails text[], read_users text[])
chunks               (document_key FK, position, excerpt, embedding vector(384), tsv tsvector)
```

- Le modèle local par défaut est `Xenova/multilingual-e5-small` (384 dimensions), chargé avec Transformers.js. Un changement de modèle impose de réindexer. Un changement de dimension exige aussi une migration du schéma.
- Index HNSW sur `embedding`, index GIN sur `tsv` (configuration `french`).

### 4. Recherche hybride, filtrée par droits

- **Vectorielle** (sens) **+ plein texte** (mots exacts). Le plein texte est indispensable pour les références juridiques : une recherche purement vectorielle trouve mal « article 17 » ou « L1222-9 ».
- Fusion des deux classements (Reciprocal Rank Fusion), puis on garde les `k` meilleurs.
- Le **filtre de droits s'applique dans la requête SQL, avant le classement**. On ne filtre jamais après coup :

```sql
WHERE EXISTS (
  SELECT 1
  FROM document_permissions p
  WHERE p.document_key = d.document_key
    AND (
      p.visibility = 'public'
      OR (p.visibility = 'domain' AND p.domain = :user_domain)
      OR :user_email = ANY (p.read_emails)
      OR :user_id = ANY (p.read_users)
    )
)
```

L’identité fournie à `searchKnowledge()` détermine les passages accessibles. Une entrée `read_roles` ou `read_services` seule ne donne pas accès tant que l’agent ne fournit pas ces attributs.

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
| `STORE` | `postgres` par défaut, `memory` pour le développement local |
| `DATABASE_URL` | PostgreSQL avec pgvector, obligatoire avec `STORE=postgres` |
| `LLM_API_KEY` | Clé du fournisseur LLM |
| `LLM_MODEL` | Modèle utilisé par l'agent |
| `EMBEDDING_PROVIDER` | `local` par défaut, `fake` pour la démo et les tests |
| `EMBEDDING_MODEL` | Modèle d’embeddings local, `Xenova/multilingual-e5-small` par défaut |
| `EMBEDDING_DIM` | 384, conformément à la migration |
| `MODELS_DIR` | Cache local des modèles, `.cache/models` par défaut |
| `EMBEDDING_OFFLINE` | `true` utilise uniquement le modèle déjà téléchargé |
| `INTERNAL_TOKEN` | Secret partagé avec l'integration-service pour `/internal/*` |

Copier `.env.example` vers `.env` et renseigner les secrets localement.

---

## Points ouverts

- **Email de l'utilisateur** : le filtre de droits a besoin de l'email et du domaine de l'utilisateur, mais la gateway ne transmet que `x-user-id` (le JWT ne contient que `sub`). Options : ajouter l'email dans le JWT et un en-tête `x-user-email` côté gateway, ou demander l'email à l'authentication-service.
- **Validation de `canonical.ts`** : l'ajout de `'regulation'` et la suppression de la troncature pour `doc` et `regulation` sont à valider avec le responsable de l'integration-service.

---

## Démarrage local

### Prototype RAG avec données fictives

Avec Node.js 22 (22.12 minimum), depuis ce dépôt dans PowerShell :

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run rag:demo -- "article 17"
npm.cmd run rag:demo -- "OPALINE-739" visiteur
npm.cmd run rag:demo -- "OPALINE-739" lea
npm.cmd test
```

La démo exécute les migrations pgvector en mémoire et charge [quatre événements fictifs au format canonique](fixtures/rag-documents.json). Elle affiche le passage et sa source. Le visiteur ne voit pas la fiche Orion. Léa y a accès. Les vecteurs de la démo sont déterministes par défaut. Pour utiliser le modèle local :

```powershell
npm.cmd run models:download
$env:EMBEDDING_PROVIDER = 'local'
$env:EMBEDDING_OFFLINE = 'true'
npm.cmd run rag:demo -- "Quel est le délai de notification ?"
Remove-Item Env:EMBEDDING_PROVIDER, Env:EMBEDDING_OFFLINE
```

La génération de réponses relève de l’agent. Il peut charger le module RAG via `RAG_MODE=real` sur [la PR de l’agent](https://github.com/Cortex-VibeCodingArena2/core-service/pull/3). Le gestionnaire d’ingestion accepte le callback `onDocumentsChanged` que l’agent fournit pour invalider son cache.

### Serveur et PostgreSQL

```bash
npm ci
cp .env.example .env
docker compose up -d --wait postgres
npm run db:migrate
npm run models:download
npm run dev
```

Renseigner `INTERNAL_TOKEN` (32 caractères ou plus) dans `.env` avant de démarrer. Envoyer le lot fictif via `POST /internal/ingest` avec cet en-tête depuis un second terminal :

```powershell
curl.exe -fsS -X POST http://localhost:3003/internal/ingest -H "x-internal-token: $env:INTERNAL_TOKEN" -H "Content-Type: application/json" --data-binary "@fixtures/rag-documents.json"
```

Définir `$env:INTERNAL_TOKEN` dans le terminal client avec la même valeur que dans `.env`. Pour le test PostgreSQL, renseigner `RAG_TEST_DATABASE_URL` vers une base dédiée avec l’extension pgvector disponible, puis lancer `npm run test:e2e`.
