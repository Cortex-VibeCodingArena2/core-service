# API Gouvernance — Alertes (« Warns »), Processus & Organigramme

Contrat d'interface HTTP exposé par `core-service` pour le front-end (via `api-gateway`) et les synchronisations internes. Ce document reflète directement l'implémentation de `src/governance/` et `src/app.ts`.

---

## 1. Authentification et en-têtes d'identité

`core-service` n'est jamais exposé directement au navigateur : il reçoit ses requêtes via `api-gateway`, qui vérifie le JWT émis par `authentication-service` puis transmet l'identité de l'utilisateur dans les en-têtes HTTP suivants (`src/governance/routes.ts`, `src/agent/profiles.ts`) :

| En-tête | Requis | Format / comportement |
|---|---|---|
| `x-user-id` | **Oui** | Identifiant utilisateur validé par `/^[A-Za-z0-9._@-]{1,128}$/`. Absent ou invalide → `401 { "error": "unauthenticated" }`. |
| `x-user-role` | Recommandé | Rôle applicatif validé par `/^[a-zA-Z0-9_-]{1,64}$/`, mis en minuscules. `dpo` est normalisé en `hr_dpo`. Si absent, repli sur le profil de démo correspondant (`DEMO_PROFILES`) ou `collaborateur`. |
| `x-user-email` | Recommandé | Adresse e-mail (`nom@domaine`). Permet de résoudre le nom d'affichage et le domaine. |

**Conventions communes :**
- Corps JSON : `Content-Type: application/json`.
- Taille maximale du corps : **64 Ko** (`65 536` octets) sur `POST /processes`, `POST /processes/draft`, `PUT /processes/:id` et `PATCH /alerts/:id` → au-delà : `413 { "error": "request_too_large" }`.
- Erreur serveur inattendue sur toute route : `500 { "error": "internal_error" }`.
- Routes internes (`/internal/*`) : jamais exposées par la gateway ; exigent l'en-tête `x-internal-token` égal (en temps constant) à `INTERNAL_TOKEN` → sinon `401 { "error": "unauthorized" }`.

---

## 2. Routes utilisées par le front

### 2.1 Organigramme

#### `GET /org`

Retourne la liste à plat des membres de l'organigramme (l'arbre se reconstruit côté front avec `managerId`).

- **Accès** : utilisateurs dont le rôle est dans `{ direction, dpo, hr_dpo, manager }` **ou** qui sont `managerId` d'au moins un membre de l'organigramme. Un collaborateur individuel sans subordonné reçoit `403`.
- **Corps de requête** : aucun.
- **Réponse `200 OK`** :

```json
{
  "members": [
    {
      "id": "alexandre",
      "name": "Alexandre Moreau",
      "email": "alexandre@cortex-demo.fr",
      "role": "direction",
      "department": "Direction"
    },
    {
      "id": "thomas",
      "name": "Thomas Bernard",
      "email": "thomas@cortex-demo.fr",
      "role": "tech",
      "department": "Tech",
      "managerId": "alexandre"
    },
    {
      "id": "marc",
      "name": "Marc Lefèvre",
      "email": "marc.lefevre@cortex-demo.fr",
      "role": "tech",
      "department": "Tech",
      "managerId": "thomas"
    }
  ]
}
```

> `managerId` est absent sur les racines (ex. Direction).

- **Codes d'erreur** :
  - `401 { "error": "unauthenticated" }` : `x-user-id` absent ou invalide.
  - `403 { "error": "forbidden", "reason": "org_manager_only" }` : l'utilisateur n'est ni direction, ni rôle manager/DPO, ni manager dans l'organigramme.

---

### 2.2 Alertes (« Warns »)

#### Flux temps réel (SSE)

> **Aucun flux SSE d'alertes n'existe dans `core-service`.** Le seul flux SSE du service est `POST /chat`. Le front doit rafraîchir les alertes en rappelant `GET /alerts` (au chargement, après une action `PATCH`, ou par polling périodique).

#### `GET /alerts`

Liste les alertes visibles par l'utilisateur courant, filtrées strictement côté serveur et triées par `createdAt` décroissant.

- **Accès** : tout utilisateur authentifié (chaque utilisateur ne reçoit que les alertes qui lui sont destinées ; la Direction voit tout).
- **Corps de requête** : aucun.
- **Réponse `200 OK`** :

```json
{
  "alerts": [
    {
      "id": "alert-proc-01",
      "kind": "process_drift",
      "severity": "warning",
      "status": "open",
      "title": "Bon de commande envoyé sans double validation",
      "shortContext": "Écart détecté sur « Validation des factures & achats fournisseurs »",
      "sourceLabel": "Gmail · Re: Renouvellement licence CloudScale (4 800 € HT)",
      "sourceTool": "gmail",
      "createdAt": "2026-12-05T09:42:00.000Z",
      "relatedProcessId": "proc-billing-01",
      "relatedProcessTitle": "Validation des factures & achats fournisseurs",
      "rawExcerpt": "« Bonjour, je confirme l’accord pour le renouvellement annuel à 4 800 € HT... »",
      "targetRoles": ["direction", "finance"],
      "recipients": ["claire", "sophie"],
      "readBy": ["claire"],
      "read": false
    }
  ]
}
```

**Champs notables d'une alerte :**
- `kind` : `"process_drift"` | `"legal_risk"` | `"knowledge_concentration"`
- `severity` : `"critical"` | `"warning"` | `"info"`
- `status` : `"open"` | `"resolved"`
- `sourceTool` : `"gmail"` | `"google_drive"` | `"microsoft_365"` | `"internal"`
- Champs optionnels selon le type : `relatedProcessId`, `relatedProcessTitle`, `relatedPerson`, `legalReference`, `aiSummary`.
- `read` : booléen calculé côté serveur pour l'utilisateur appelant (`readBy.includes(x-user-id)`).

- **Codes d'erreur** :
  - `401 { "error": "unauthenticated" }` : `x-user-id` absent ou invalide.

#### `PATCH /alerts/:id`

Met à jour l'état lu/non lu pour l'utilisateur courant et/ou le statut de résolution de l'alerte.

- **Accès** : tout utilisateur authentifié autorisé à voir cette alerte (`canViewAlert`).
- **Corps de requête** (au moins l'un des deux champs est obligatoire ; les deux peuvent être envoyés ensemble) :

```json
{
  "read": true,
  "status": "resolved"
}
```

| Champ | Type | Rôle |
|---|---|---|
| `read` | `boolean` (optionnel) | `true` ajoute `x-user-id` dans `readBy` ; `false` l'en retire. N'affecte pas les autres destinataires. |
| `status` | `"open" \| "resolved"` (optionnel) | Passe l'alerte en résolue ou la rouvre (partagé entre destinataires). |

- **Réponse `200 OK`** :

```json
{
  "alert": {
    "id": "alert-proc-01",
    "kind": "process_drift",
    "severity": "warning",
    "status": "resolved",
    "title": "Bon de commande envoyé sans double validation",
    "shortContext": "Écart détecté sur « Validation des factures & achats fournisseurs »",
    "sourceLabel": "Gmail · Re: Renouvellement licence CloudScale (4 800 € HT)",
    "sourceTool": "gmail",
    "createdAt": "2026-12-05T09:42:00.000Z",
    "relatedProcessId": "proc-billing-01",
    "relatedProcessTitle": "Validation des factures & achats fournisseurs",
    "rawExcerpt": "« Bonjour, je confirme l’accord... »",
    "targetRoles": ["direction", "finance"],
    "recipients": ["claire", "sophie"],
    "readBy": ["claire"],
    "read": true
  }
}
```

- **Codes d'erreur** :
  - `400 { "error": "invalid_body" }` : JSON invalide, valeur hors enum/type, ou corps vide `{}` (ni `status` ni `read`).
  - `401 { "error": "unauthenticated" }` : identité absente ou invalide.
  - `403 { "error": "forbidden" }` : l'utilisateur n'a pas accès à cette alerte.
  - `404 { "error": "not_found" }` : aucune alerte avec cet `id`.
  - `413 { "error": "request_too_large" }` : corps > 64 Ko.

#### `POST /alerts/:id/summarize`

Génère (ou renvoie depuis le cache stocké sur l'alerte) une synthèse IA actionnable (`summary`, `impact`, `recommendation`) avec repli déterministe si le LLM est absent ou échoue.

- **Accès** : tout utilisateur authentifié autorisé à voir cette alerte (`canViewAlert`).
- **Corps de requête** : aucun.
- **Réponse `200 OK`** :

```json
{
  "alert": {
    "id": "alert-legal-02",
    "status": "open",
    "read": false,
    "aiSummary": {
      "summary": "Le contenu présente un risque juridique (RGPD Art. 32 & 33) et a été bloqué avant indexation.",
      "impact": "Exposition réglementaire tant que le fichier reste accessible en clair.",
      "recommendation": "Supprimer ou anonymiser la source immédiatement et informer le DPO.",
      "generatedAt": "14:25",
      "mode": "live"
    }
  },
  "aiSummary": {
    "summary": "Le contenu présente un risque juridique (RGPD Art. 32 & 33) et a été bloqué avant indexation.",
    "impact": "Exposition réglementaire tant que le fichier reste accessible en clair.",
    "recommendation": "Supprimer ou anonymiser la source immédiatement et informer le DPO.",
    "generatedAt": "14:25",
    "mode": "live"
  }
}
```

> `mode` vaut `"live"` (généré par le LLM) ou `"fallback"` (repli sans LLM).

- **Codes d'erreur** : `401 unauthenticated`, `403 forbidden`, `404 not_found`.

---

### 2.3 Processus

Toutes les routes `/processes*` qui renvoient un ou plusieurs processus utilisent la même structure enrichie (`ProcessWithHierarchy`) :

```json
{
  "id": "proc-billing-01",
  "parentId": "proc-company-00",
  "title": "Validation des factures & achats fournisseurs",
  "department": "Finance",
  "summary": "Encadre toute dépense fournisseur supérieure à 2 500 € avant engagement ou règlement.",
  "trigger": "Lors de la réception d’un devis ou d’une facture fournisseur supérieure à 2 500 € HT, ou d’une demande de changement de RIB",
  "owner": "Alexandre Moreau",
  "status": "validated",
  "sourceKind": "google",
  "sourceLabel": "Google Drive · Politique_Achats_2026.pdf + fils Gmail Finance",
  "steps": [
    "Réception du devis ou de la facture sur finance@entreprise.fr et dépôt dans Drive / Achats.",
    "Double validation écrite (Manager + Direction) obligatoire pour tout montant > 2 500 € HT."
  ],
  "rules": [
    {
      "id": "r-bill-1",
      "text": "Aucun bon de commande ou règlement > 2 500 € HT ne peut être envoyé sans double validation écrite.",
      "severity": "critical"
    }
  ],
  "targetRoles": ["direction", "finance"],
  "updatedAt": "2026-12-03T10:00:00.000Z",
  "validatedAt": "12 nov. 2026",
  "validatedBy": "Alexandre Moreau",
  "level": 1,
  "inheritedRules": [
    {
      "id": "r-corp-1",
      "text": "Tout engagement financier ou paiement significatif exige une validation à deux niveaux.",
      "severity": "critical",
      "fromProcessId": "proc-company-00",
      "fromProcessTitle": "Règles communes de l'entreprise"
    }
  ]
}
```

**Champs calculés / normalisés sur chaque réponse :**
- `parentId` : `string | null` (`null` pour une racine).
- `trigger` : `string | null` (situation déclenchant le processus, max 300 caractères ; `null` si absent).
- `level` : profondeur dans la pyramide (`0` = racine, `1` = enfant direct, `2` = petit-enfant, etc.).
- `inheritedRules` : règles de tous les ancêtres, ordonnées **de la racine vers le parent direct**, avec `fromProcessId` et `fromProcessTitle`.
- `validatedAt` / `validatedBy` : présents uniquement après passage par `POST /processes/:id/validate` (ou sur les processus déjà validés).

#### `GET /processes`

Retourne les processus visibles par l'utilisateur, triés par `updatedAt` décroissant.

- **Accès** : gestionnaires de processus uniquement (`canManageProcesses` : rôle dans `{ direction, dpo, hr_dpo, manager }` ou manager direct d'au moins un membre dans l'organigramme).
  - La Direction voit tous les processus.
  - Un manager non-direction voit les processus de son périmètre départemental, les racines communes d'entreprise (ex. `proc-company-00`), ceux autorisés par son rôle, ainsi que tous les ancêtres nécessaires à la reconstruction de l'arbre.
- **Corps de requête** : aucun.
- **Réponse `200 OK`** : `{ "processes": [ /* ProcessWithHierarchy[] */ ] }`.
- **Codes d'erreur** :
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` : collaborateur sans droit de gestion de processus.

#### `POST /processes`

Crée un processus manuellement (ou met à jour un `id` existant si fourni et modifiable par l'appelant).

- **Accès** : gestionnaires de processus (`canManageProcesses`).
  - **Direction** : peut créer une racine (`parentId` omis ou `null`) ou un enfant sous tout parent existant ; doit fournir `department`.
  - **Manager non-direction** : `parentId` **obligatoire** (pointant vers un processus visible par lui) ; `department` est **forcé côté serveur** au département du manager (issu de l'organigramme ou du profil).
- **Corps de requête** (JSON, max 64 Ko) :

```json
{
  "parentId": "proc-company-00",
  "title": "Émission de devis client",
  "department": "Finance",
  "summary": "Encadre la validation de tout devis commercial avant envoi.",
  "trigger": "Quand un client demande un devis",
  "sourceKind": "google",
  "sourceLabel": "Édition manuelle",
  "steps": ["Chiffrer le périmètre", "Faire relire par le responsable"],
  "rules": [
    {
      "id": "r-devis-1",
      "text": "Aucun devis supérieur à 10 000 € HT ne part sans validation écrite.",
      "severity": "critical"
    }
  ],
  "status": "draft"
}
```

| Champ | Contraintes zod | Défaut |
|---|---|---|
| `id` | `string` (1..120 car.), optionnel | généré (`proc-<ts>-<uuid8>`) |
| `parentId` | `string \| null` (trim, max 120 car.), optionnel (`""`/`null` = racine) | `null` (interdit hors Direction) |
| `title` | `string` (trim, 2..200 car.), **requis** | — |
| `department` | `string` (trim, 1..100 car.), requis pour Direction, forcé au périmètre pour un manager | — |
| `summary` | `string` (trim, max 2 000 car.), optionnel | `""` |
| `trigger` | `string \| null` (trim, max 300 car.), optionnel (`""`/`null` → `null`) | `null` |
| `sourceKind` | `"google" \| "microsoft" \| "report"`, optionnel | `"google"` |
| `sourceLabel` | `string` (trim, max 300 car.), optionnel | `"Édition manuelle"` |
| `steps` | `string[]` (1..20 éléments, chacun trim 1..500 car.), **requis** | — |
| `rules` | `Array<{ id: string(1..80), text: string(trim 1..500), severity: "critical"\|"warning" }>` (1..20 éléments), **requis** | — |
| `status` | `"draft" \| "validated"`, optionnel | `"draft"` |

> Note : créer directement avec `status: "validated"` ne renseigne pas `validatedAt` / `validatedBy` ; privilégier `POST /processes/:id/validate` pour la validation nominative.

- **Réponse `201 Created`** : `{ "process": { /* ProcessWithHierarchy */ } }`.
- **Codes d'erreur** :
  - `400 { "error": "invalid_body" }` : schéma invalide (ex. `trigger` > 300 car., `steps`/`rules` vides, `department` absent pour Direction).
  - `400 { "error": "parent_required" }` : manager non-direction créant sans `parentId`.
  - `400 { "error": "unknown_parent" }` : `parentId` inexistant.
  - `400 { "error": "cycle" }` : `parentId === id` ou création d'un cycle.
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` : pas gestionnaire de processus.
  - `403 { "error": "forbidden" }` : `parentId` hors périmètre visible du manager, ou `id` existant hors périmètre modifiable.
  - `409 { "error": "parent_not_validated" }` : `status: "validated"` demandé alors que le parent ou un ancêtre est encore `draft`.
  - `413 { "error": "request_too_large" }` : corps > 64 Ko.

#### `PUT /processes/:id`

Modifie un processus existant.

- **Accès** : gestionnaire de processus autorisé à modifier ce processus (`canModifyProcess` : Direction sur tout processus ; manager uniquement sur les processus de son périmètre départemental).
- **Corps de requête** : même schéma zod que `POST /processes` (`title`, `steps` et `rules` sont requis ; `summary`, `sourceKind`, `sourceLabel` prennent leurs valeurs par défaut s'ils sont omis).
  - `parentId` : omis → conserve le parent actuel ; `null` ou `""` → détache en racine (Direction uniquement, sinon `400 parent_required`) ; nouvel identifiant → vérifie existence, absence de cycle et visibilité.
  - `trigger` : omis → conserve le déclencheur actuel ; chaîne non vide (≤ 300 car.) → remplace ; `null` ou `""` → efface le déclencheur (`null` en réponse).
  - `department` : libre pour la Direction (défaut : valeur actuelle) ; pour un manager, accepté seulement s'il reste dans son périmètre départemental, sinon forcé à son périmètre.
  - `status` : omis → conserve le statut actuel.
- **Réponse `200 OK`** : `{ "process": { /* ProcessWithHierarchy */ } }`.
- **Codes d'erreur** :
  - `400 { "error": "invalid_body" }` : JSON ou schéma invalide (ex. `trigger` > 300 car.).
  - `400 { "error": "parent_required" }` : manager tentant de passer `parentId: null`.
  - `400 { "error": "unknown_parent" }` : nouveau `parentId` inexistant.
  - `400 { "error": "cycle" }` : rattachement sous soi-même ou un descendant.
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` ou `403 { "error": "forbidden" }` (processus ou nouveau parent hors périmètre du manager).
  - `404 { "error": "not_found" }` : processus introuvable.
  - `409 { "error": "parent_not_validated" }` : statut résultant `"validated"` alors que le parent ou un ancêtre est en `draft`.
  - `413 { "error": "request_too_large" }` : corps > 64 Ko.

#### `DELETE /processes/:id`

Supprime un processus feuille (sans enfant).

- **Accès** : `canManageProcesses` et `canModifyProcess` (Direction sur tout ; manager sur son département uniquement).
- **Corps de requête** : aucun.
- **Réponse `200 OK`** :

```json
{ "deleted": true }
```

- **Codes d'erreur** :
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` ou `403 { "error": "forbidden" }`
  - `404 { "error": "not_found" }`
  - `409 { "error": "has_children" }` : au moins un processus a `parentId === id` ; supprimer ou rattacher les enfants d'abord.

#### `POST /processes/:id/validate`

Valide un processus en `status: "validated"`, enregistre `validatedAt` (date `fr-FR`, ex. `"5 déc. 2026"`), `validatedBy` (nom de l'utilisateur) et met à jour `updatedAt`. Un processus validé sert de référence pour la détection d'écarts lors des ingestions.

- **Accès** : `canManageProcesses` et `canModifyProcess`.
- **Corps de requête** : aucun.
- **Réponse `200 OK`** : `{ "process": { /* ProcessWithHierarchy avec status: "validated", validatedAt, validatedBy */ } }`.
- **Codes d'erreur** :
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` ou `403 { "error": "forbidden" }`
  - `404 { "error": "not_found" }`
  - `409 { "error": "parent_not_validated" }` : au moins un ancêtre dans la pyramide est encore en `draft`.

#### `POST /processes/draft`

Génère et **enregistre immédiatement** un brouillon de processus (`status: "draft"`) à partir d'un sujet, d'un rapport fourni ou du corpus interne RAG, en injectant les règles effectives du parent dans le prompt du LLM s'il y a un `parentId`. Le LLM propose aussi un déclencheur (`trigger`), repris s'il est non vide et ≤ 300 caractères ; en mode repli sans LLM, le brouillon est tout de même créé avec `trigger: null`.

- **Accès** : `canManageProcesses`.
  - **Direction** : `parentId` optionnel (racine ou enfant).
  - **Manager non-direction** : `parentId` **obligatoire** (visible par le manager), département forcé au périmètre du manager.
- **Corps de requête** (JSON, max 64 Ko) :

```json
{
  "topic": "Déploiement microservices SEPA",
  "sourceKind": "google",
  "parentId": "proc-sepa-02",
  "reportName": "Audit_Q4.md",
  "reportText": "Synthèse des exigences de revue avant déploiement..."
}
```

| Champ | Contraintes zod | Défaut |
|---|---|---|
| `topic` | `string` (trim, 2..200 car.), **requis** | — |
| `sourceKind` | `"google" \| "microsoft" \| "report"`, optionnel | `"google"` |
| `reportText` | `string` (max 12 000 car.), optionnel (si absent, recherche RAG interne `k=5`) | — |
| `reportName` | `string` (max 200 car.), optionnel | — |
| `parentId` | `string \| null` (trim, max 120 car.), optionnel pour Direction, **requis** sinon | `null` |

- **Réponse `201 Created`** : `{ "process": { /* ProcessWithHierarchy avec status: "draft" */ } }`.
- **Codes d'erreur** :
  - `400 { "error": "invalid_body" }` : schéma invalide.
  - `400 { "error": "parent_required" }` : manager non-direction sans `parentId`.
  - `400 { "error": "unknown_parent" }` : `parentId` inexistant.
  - `401 { "error": "unauthenticated" }`
  - `403 { "error": "forbidden", "reason": "process_manager_only" }` ou `403 { "error": "forbidden" }` (parent hors périmètre visible du manager).
  - `413 { "error": "request_too_large" }` : corps > 64 Ko.

---

## 3. Règles métier en bref

### Routage des alertes (qui reçoit quoi)

Calculé lors de la création d'une alerte (`resolveAlertRecipients` dans `src/governance/routing.ts`), sans jamais remonter au N+2 ni fuiter vers un autre département :

| Type (`kind`) | Destinataires (`recipients`) |
|---|---|
| `legal_risk` | Membres `dpo` / `hr_dpo` + personne concernée (`relatedPerson`) + son **manager direct** uniquement (si identifiés dans l'organigramme). |
| `knowledge_concentration` | Personne concernée + son **manager direct** + membres `dpo` / `hr_dpo` (RH). |
| `process_drift` | Responsable (`owner`) du processus lié (`relatedProcessId`) + personne concernée + son **manager direct**. |

**Filtrage à la lecture (`canViewAlert`) :**
1. Le rôle `direction` voit **toutes** les alertes (même s'il n'est pas dans `recipients`).
2. Si `recipients` est non vide, seuls les utilisateurs dont l'`id` figure dans `recipients` ont accès.
3. Si `recipients` est vide (ex. alertes de démonstration seedées), repli sur `targetRoles` puis sur le type d'alerte par rôle (`hr_dpo` → `legal_risk` / `knowledge_concentration`, `finance` → `process_drift`, `tech` → `knowledge_concentration`).

### Pyramide des processus

- **Gestionnaires** : rôles `direction`, `dpo`/`hr_dpo`, `manager`, ou tout membre ayant au moins un subordonné direct dans l'organigramme.
- **Création** : seule la `direction` crée des racines (`parentId: null`, `level: 0`). Les managers créent exclusivement des enfants (`parentId` obligatoire) dans leur périmètre départemental (les intitulés proches sont regroupés par famille : `finance`, `hr_dpo`, `tech`, ou correspondance exacte normalisée).
- **Modification / validation / suppression** : `direction` sur tout l'arbre ; manager uniquement sur les processus de son périmètre départemental (la racine Direction lui est visible en lecture seule pour y rattacher des enfants, jamais modifiable).
- **Héritage des règles** : `inheritedRules` agrège toutes les règles des ancêtres de la racine jusqu'au parent direct. Les règles effectives d'un processus sont `inheritedRules` + `rules`.
- **Intégrité** : validation ascendante obligatoire (tous les ancêtres doivent être `validated` → sinon `409 parent_not_validated`), cycles interdits (`400 cycle`), suppression impossible tant que des enfants existent (`409 has_children`).

### État lu / non lu

- Persisté dans `readBy: string[]` sur chaque alerte (liste des `userId` l'ayant lue).
- Exposé sous forme d'un booléen `read` calculé par utilisateur courant sur `GET /alerts`, `PATCH /alerts/:id` et `POST /alerts/:id/summarize`.
- **Individuel et indépendant du statut** : marquer une alerte lue pour un utilisateur ne change ni `read` pour ses collègues/managers/Direction, ni `status` (`open`/`resolved`). Lors d'une ré-ingestion sur le même `id` d'alerte, `readBy` est conservé.

---

## 4. Route interne : `PUT /internal/org`

Importe l'organigramme depuis un service interne (ex. `integration-service`). **Jamais exposée par la gateway.**

- **Authentification** : en-tête `x-internal-token: <INTERNAL_TOKEN>` (`401 { "error": "unauthorized" }` sinon).
- **Limite de taille** : `1 Mo` (`1 048 576` octets → `413 { "error": "request_too_large" }`).
- **Corps de requête** :

```json
{
  "mode": "replace",
  "members": [
    {
      "id": "nadia",
      "name": "Nadia Benali",
      "email": "nadia@acme.fr",
      "role": "direction",
      "department": "Direction"
    },
    {
      "id": "julien",
      "name": "Julien Morel",
      "email": "julien@acme.fr",
      "role": "sales",
      "department": "Ventes",
      "managerId": "nadia"
    }
  ]
}
```

| Champ | Contraintes |
|---|---|
| `mode` | `"replace"` (défaut) ou `"merge"`. |
| `members` | Tableau de `0..5 000` objets `OrgMember`. |
| `members[].id` | `string` (trim, 1..128 car.), unique dans le lot. |
| `members[].name` | `string` (trim, 1..200 car.). |
| `members[].email` | `string` (trim, max 320 car., format e-mail valide). |
| `members[].role` | `string` (trim, 1..64 car.). |
| `members[].department` | `string` (trim, 1..120 car.). |
| `members[].managerId` | `string \| null` (trim, max 128 car., optionnel ; `null` ou `""` = racine). |

**Modes :**
- `replace` : remplace l'intégralité de la table `org_members` (dans une transaction PostgreSQL). Exige au moins une racine (`managerId` absent/`null`).
- `merge` : conserve les membres existants et insère/met à jour par `id` les membres fournis ; un `managerId` peut référencer un membre déjà présent en base.

**Réponse `200 OK`** :

```json
{ "count": 2 }
```

**Codes d'erreur :**
- `400 { "error": "invalid_org", "reason": "..." }` :
  - erreur de schéma zod (ex. `"members.0.email: Invalid email address"`),
  - `"duplicate_id:<id>"` : doublon d'`id` dans le lot,
  - `"unknown_manager:<id>"` : `managerId` ne correspondant à aucun membre connu,
  - `"cycle:<id>"` : boucle dans la chaîne `managerId`,
  - `"no_root"` : aucune racine en mode `replace`.
- `401 { "error": "unauthorized" }` : `x-internal-token` absent ou incorrect.
- `413 { "error": "request_too_large" }` : corps > 1 Mo.

---

## 5. Écrans attendus côté front

- **Liste des alertes & badge non lu** : alimentée par `GET /alerts` (rafraîchie par re-fetch/polling faute de SSE). Le badge de navigation affiche le nombre d'alertes avec `read === false`. Chaque carte distingue l'état lu/non lu, la sévérité (`critical`/`warning`/`info`) et le type (`kind`), et propose : marquer lu/non lu (`PATCH { read }`), résoudre/rouvrir (`PATCH { status }`) et afficher le résumé IA (`POST /alerts/:id/summarize`).
- **Arbre des processus & règles héritées** : construit depuis `GET /processes` via `parentId` et `level`. La fiche d'un processus affiche son déclencheur (`trigger`, masqué ou indiqué comme non défini s'il vaut `null`), ses règles héritées (`inheritedRules`) en lecture seule avec l'origine (`fromProcessTitle`), puis ses règles propres (`rules`). Les actions « Valider » (`POST /processes/:id/validate`) et « Supprimer » (`DELETE /processes/:id`) reflètent les contraintes métier (validation impossible tant qu'un ancêtre est `draft`, suppression impossible s'il y a des enfants ; édition masquée sur les nœuds hors département pour les managers).
- **Création avec parent** : formulaire manuel (`POST /processes`) ou génération de brouillon IA (`POST /processes/draft`) incluant le champ optionnel `trigger` (300 car. max) et un sélecteur de processus parent (`parentId`) obligatoire pour les managers non-direction et optionnel pour la Direction, avec prévisualisation des règles héritées du parent choisi.
- **Organigramme (direction / managers)** : vue en lecture seule construite depuis `GET /org` (reconstitution hiérarchique via `managerId`, affichage nom, rôle, département). Entrée masquée ou état « accès réservé » si l'API renvoie `403 org_manager_only`.
