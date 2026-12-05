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
- Taille maximale du corps : **256 Ko** sur les routes `/processes*` (5 Mo pour `POST /processes/draft/upload`) et **64 Ko** sur `PATCH /alerts/:id` → au-delà : `413 { "error": "request_too_large" }`.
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

Un processus est saisi par l'entreprise, jamais deviné : on part d'un document (rapport, note, procédure, n'importe quel format texte, PDF ou Word) ou d'une saisie manuelle. L'IA aide à le mettre en forme et à le reformuler, un responsable le valide ou le rejette. La dernière version validée sert de référence aux alertes d'écart et au chatbot.

**Cycle de vie** (`status`) :

| Statut | Libellé à afficher | Sens |
|---|---|---|
| `draft` | Proposé | En attente de décision (création, brouillon IA, modification, affinage). |
| `validated` | Validé | Référence active. `version` = numéro de cette version. |
| `rejected` | Rejeté | Écarté. Le modifier (édition ou affinage) le repropose. |

**Versions.** Valider crée une version figée (`version` 1, 2, 3…). Modifier un processus validé le repasse en `draft`, mais **sa dernière version validée reste la référence** pour les alertes et le chatbot tant que la révision n'est pas validée. Rejeter une révision rétablit la version validée précédente.

Toutes les routes qui renvoient un processus utilisent la même structure (`ProcessWithHierarchy`) :

```json
{
  "id": "proc-billing-01",
  "parentId": "proc-company-00",
  "title": "Validation des factures & achats fournisseurs",
  "department": "Finance",
  "summary": "Encadre toute dépense fournisseur supérieure à 2 500 € avant engagement ou règlement.",
  "trigger": "Réception d'un devis ou d'une facture fournisseur, ou demande de changement de RIB",
  "owner": "Claire Laurent",
  "status": "validated",
  "version": 2,
  "sourceKind": "report",
  "sourceLabel": "Document · Procédure achats fournisseurs.pdf",
  "sourceDocumentKey": null,
  "steps": [
    "Le demandeur formalise par écrit l'objet, le montant HT et le centre de coûts.",
    "Au-delà de 2 500 € HT, double validation écrite Finance puis Direction avant envoi du bon de commande."
  ],
  "rules": [
    {
      "id": "r-bill-1",
      "text": "Aucun bon de commande > 2 500 € HT n'est envoyé sans double validation écrite.",
      "severity": "critical",
      "signal": "Mail d'envoi d'un bon de commande au fournisseur"
    }
  ],
  "appliesTo": {
    "description": "Achats, factures et règlements fournisseurs",
    "keywords": ["bon de commande", "facture", "fournisseur", "rib", "devis"],
    "sources": ["gmail", "google_drive"]
  },
  "calls": ["proc-supplier-onboarding"],
  "targetRoles": ["direction", "finance"],
  "updatedAt": "2026-12-06T10:00:00.000Z",
  "validatedAt": "2026-12-06T10:00:00.000Z",
  "validatedBy": "Alexandre Moreau",
  "level": 1,
  "inheritedRules": [
    {
      "id": "r-corp-1",
      "text": "Tout engagement financier significatif exige une validation à deux niveaux.",
      "severity": "critical",
      "fromProcessId": "proc-company-00",
      "fromProcessTitle": "Règles communes de l'entreprise"
    }
  ]
}
```

| Champ | Sens |
|---|---|
| `status`, `version` | Voir le cycle de vie. `version: 0` = jamais validé. |
| `trigger` | Situation qui déclenche le processus (300 car. max), `null` si absent. |
| `steps` | Étapes dans l'ordre. Les conditions restent simples (« au-delà de 2 500 € HT… »). |
| `rules` | Règles vérifiables. `severity` : `critical` (obligatoire) ou `warning`. `signal` (optionnel) : où un écart se voit ; aide l'IA, ne bloque rien. |
| `appliesTo` | **À quoi le processus s'applique** : description, mots-clés, outils sources (`gmail`, `google_drive`… ; vide = tous). Sert à choisir les mails et documents comparés au processus. |
| `calls` | Processus appelés par celui-ci (ex. recrutement → onboarding). |
| `parentId`, `level`, `inheritedRules` | Pyramide : un processus enfant hérite des règles de ses ancêtres (lecture seule). |
| `sourceKind`, `sourceLabel`, `sourceDocumentKey` | Origine : `report` (document déposé ou collé), `manual`, `google` / `microsoft` (document Drive / SharePoint). |
| `validatedAt` / `validatedBy`, `rejectedAt` / `rejectedBy` / `rejectionReason` | Traçabilité de la dernière décision (ISO 8601). |

Les réponses de création, modification, brouillon et affinage ajoutent `conflicts`, la liste (souvent vide) des processus validés que celui-ci recoupe ou contredit. **Un conflit n'empêche rien** : c'est une information à afficher avant de valider.

```json
{ "processId": "proc-devis-01", "title": "Émission de devis client", "kind": "contradiction", "explanation": "Le seuil de double validation est de 5 000 € ici contre 2 500 € dans le processus validé." }
```

`kind` : `overlap` (même situation couverte, sans contradiction) ou `contradiction` (les deux ne peuvent pas être suivis en même temps).

**Accès.** Les routes `/processes*` sont réservées aux gestionnaires de processus (direction, managers, DPO : `canManageProcesses`). La Direction agit sur tout l'arbre ; un manager agit sur son département et crée seulement des processus enfants (`parentId` obligatoire). Tout le monde peut **consulter** les processus validés via le chatbot (§ 2.4).

**Erreurs communes à toutes les routes `/processes*`** : `401 unauthenticated`, `403 { "error": "forbidden", "reason": "process_manager_only" }`, `403 forbidden` (hors périmètre), `404 not_found`, `400 invalid_body`, `413 request_too_large` (corps > 256 Ko, fichier > 5 Mo).

#### `GET /processes`

`{ "processes": ProcessWithHierarchy[] }`, triés par `updatedAt` décroissant. La Direction voit tout ; un manager voit son périmètre, les racines communes et les ancêtres utiles à l'arbre.

#### `POST /processes/draft` — brouillon IA à partir d'un texte

Le front envoie le texte du document (collé, ou extrait côté client). L'IA en tire titre, déclencheur, étapes, règles, champ d'application et processus appelés, **sans rien inventer** ; le brouillon est enregistré en `draft`.

```json
{ "reportText": "Note interne Finance — Validation des factures…\n1. Demande d'achat…", "reportName": "Procédure achats.docx", "topic": "Achats fournisseurs", "parentId": "proc-company-00" }
```

| Champ | Contraintes |
|---|---|
| `reportText` | **requis**, 20 à 96 000 caractères (l'IA lit les 24 000 premiers). |
| `reportName` | optionnel, 200 car. max. |
| `topic` | optionnel, 2 à 200 car. ; sinon le titre vient du document. |
| `parentId` | optionnel pour la Direction, **requis** pour un manager. |
| `sourceKind` | optionnel, `report` par défaut. |
| `sourceDocumentKey` | optionnel, clé du document indexé d'origine. |

`201 { "process": …, "conflicts": [...] }`. Sans IA disponible, le brouillon reprend les lignes numérotées du document comme étapes. Erreurs : `400 parent_required`, `400 unknown_parent`.

#### `POST /processes/draft/upload` — brouillon IA à partir d'un fichier

`multipart/form-data` : `file` (**requis** : `.txt`, `.md`, `.pdf`, `.docx`, 5 Mo max), `topic` et `parentId` optionnels. Même réponse que `/processes/draft`. Erreur propre : `415 { "error": "unsupported_document", "reason": "…" }` (format non pris en charge, fichier vide ou trop gros). Un PDF scanné sans texte est refusé.

#### `POST /processes/:id/refine` — affiner par conversation

```json
{ "instruction": "Ajoute qu'on appelle le fournisseur avant tout changement de RIB, et passe la règle 2 en avertissement." }
```

L'IA applique la consigne, ne change rien d'autre (les identifiants des règles conservées restent les mêmes) et repasse le processus en `draft`. Réponse `200 { "process": …, "changes": ["Ajout d'une étape de contre-appel…", "Règle 2 passée en avertissement"], "conflicts": [...] }`. `instruction` : 3 à 2 000 car. Erreur propre : `503 { "error": "llm_unavailable" }`.

#### `POST /processes` — saisie manuelle

| Champ | Contraintes | Défaut |
|---|---|---|
| `id` | optionnel, 120 car. max ; déjà pris → `409 already_exists` | généré |
| `parentId` | optionnel pour la Direction, **requis** pour un manager | racine |
| `title` | **requis**, 2 à 200 car. | — |
| `department` | requis pour la Direction ; forcé au département d'un manager | — |
| `summary` | 2 000 car. max | `""` |
| `trigger` | 300 car. max, `null` ou `""` = aucun | aucun |
| `steps` | **requis**, 1 à 20 étapes de 500 car. max | — |
| `rules` | 0 à 20 `{ id, text, severity, signal? }` | `[]` |
| `appliesTo` | `{ description ≤ 500, keywords ≤ 12, sources ≤ 8 }` | vide |
| `calls` | identifiants de processus existants (≤ 20) | `[]` |
| `sourceKind`, `sourceLabel`, `sourceDocumentKey` | origine | `manual`, `Édition manuelle` |

Le processus est créé en `draft` : **la validation passe toujours par `POST /processes/:id/validate`** (le champ `status` n'est plus accepté). `201 { "process": …, "conflicts": [...] }`. Erreurs : `400 parent_required`, `400 unknown_parent`, `400 unknown_called_process`.

#### `PUT /processes/:id` — modification manuelle

Même corps que `POST /processes` (`title` et `steps` requis). `parentId`, `trigger`, `sourceDocumentKey`, `appliesTo`, `calls` omis → valeur actuelle conservée ; `parentId: null` → racine (Direction seulement). Le processus repasse en `draft` (sa version validée reste la référence). `200 { "process": …, "conflicts": [...] }`. Erreurs : `400 parent_required`, `400 unknown_parent`, `400 cycle`, `400 unknown_called_process`.

#### `POST /processes/:id/validate` — valider

Sans corps. Seulement depuis `draft`. Incrémente `version`, fige la version, renseigne `validatedAt` / `validatedBy`. `200 { "process": … }`. Erreurs : `409 not_proposed` (déjà validé ou rejeté), `409 parent_not_validated` (un ancêtre n'a encore aucune version validée).

#### `POST /processes/:id/reject` — rejeter

Corps optionnel `{ "reason": "Le seuil est faux" }` (500 car. max). Seulement depuis `draft`.
- Processus déjà validé une fois (révision en cours) → la dernière version validée est rétablie : `200 { "process": …, "restoredVersion": 2 }`.
- Processus jamais validé → `status: "rejected"` avec `rejectedAt`, `rejectedBy`, `rejectionReason`.

Erreur : `409 not_proposed`.

#### `GET /processes/:id/versions`

`{ "versions": [{ "processId", "version", "snapshot": ProcessRecord, "validatedAt", "validatedBy" }] }`, de la plus récente à la plus ancienne.

#### `GET /processes/:id/conflicts`

`{ "conflicts": ProcessConflict[] }`, recalculés à la demande (à afficher sur la fiche avant validation).

#### `DELETE /processes/:id`

`{ "deleted": true }`. Supprime aussi les versions et retire le processus des `calls` des autres. Erreur : `409 has_children`.

### 2.4 Processus dans le chatbot

Aucune route à ajouter : `POST /chat` dispose de l'outil `search_processes`. À une question comme « Je dois commander une prestation, c'est quoi le process ? », le chatbot répond avec les étapes dans l'ordre, les règles obligatoires (héritées comprises) et les processus appelés de la **dernière version validée**. L'événement SSE `tool` porte `name: "search_processes"` : le front peut afficher « Processus consulté ». Ouvert à tous les utilisateurs.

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
- **Intégrité** : validation ascendante obligatoire (chaque ancêtre doit avoir une version validée → sinon `409 parent_not_validated`), cycles interdits (`400 cycle`), suppression impossible tant que des enfants existent (`409 has_children`).
- **Référence des alertes** : la détection d'écarts compare chaque mail ou document ingéré à la dernière version validée des processus dont `appliesTo` (outils sources, mots-clés), le titre ou le déclencheur correspondent, avec leurs règles héritées et leurs `signal`. L'IA ne signale un écart que s'il est clair : c'est une surveillance qui remet sur le droit chemin, pas un contrôle bloquant.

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
- **Organigramme (direction / managers)** : vue en lecture seule construite depuis `GET /org` (reconstitution hiérarchique via `managerId`, affichage nom, rôle, département). Entrée masquée ou état « accès réservé » si l'API renvoie `403 org_manager_only`.

### Menu « Processus » (gestionnaires uniquement)

Entrée de menu visible seulement si `GET /processes` ne renvoie pas `403 process_manager_only`.

**1. Liste / arbre des processus** — `GET /processes`
- Arbre construit avec `parentId` et `level`. Chaque ligne : titre, département, badge de statut (Proposé / Validé / Rejeté), `v{version}` si `version > 0`, et une pastille « révision en cours » quand `status: "draft"` et `version > 0`.
- Filtres : statut, département. Recherche par titre.
- Bouton **« Nouveau processus »** → écran 2.

**2. Créer un processus** — trois façons, dans cet ordre de mise en avant :
- **« Déposer un document »** (recommandé) : zone de dépôt `.pdf`, `.docx`, `.txt`, `.md` (5 Mo max) → `POST /processes/draft/upload`. Afficher un état « L'IA lit votre document… » (quelques secondes).
- **« Coller un texte »** : zone de texte → `POST /processes/draft`.
- **« Saisir à la main »** : formulaire de l'écran 3 vide → `POST /processes`.
- Champs communs : sélecteur **processus parent** (obligatoire pour un manager, optionnel pour la Direction, avec aperçu des règles héritées) et **sujet** optionnel.
- `415 unsupported_document` → message « Format non pris en charge ou document sans texte (PDF scanné ?) ».
- Après création, ouvrir la fiche (écran 3) du brouillon.

**3. Fiche processus** (lecture et édition)
- En-tête : titre, département, statut, version, responsable, origine (`sourceLabel`), dernière décision (`validatedBy` / `validatedAt` ou `rejectedBy` / `rejectionReason`).
- Sections : **Déclencheur** · **Étapes** (liste ordonnée, réordonnable en édition) · **Règles héritées** (lecture seule, avec « héritée de … ») · **Règles** (texte, obligatoire / avertissement, « où ça se voit » = `signal`) · **S'applique à** (description, mots-clés en puces, outils sources en cases à cocher : Gmail, Drive, Agenda, Outlook, SharePoint, Teams) · **Processus appelés** (`calls`, sélecteur multiple parmi les processus existants, liens cliquables).
- **Bandeau conflits** si `conflicts` n'est pas vide : « ⚠ Recoupe le processus validé "X" : … ». Couleur plus forte pour `contradiction`. Boutons dans le bandeau : **« Voir X »** (ouvre l'autre fiche) et **« Ignorer »** (masque le bandeau). Rafraîchi après chaque sauvegarde et via `GET /processes/:id/conflicts` à l'ouverture.
- Boutons, selon le statut :
  - `draft` : **« Valider »** (`POST /:id/validate`, confirmation « Ce processus deviendra la référence pour les alertes ») · **« Rejeter »** (`POST /:id/reject`, fenêtre avec motif optionnel ; si `version > 0`, libellé « Abandonner la révision » et message « La version v{n} validée est rétablie ») · **« Modifier »** · **« Affiner avec l'IA »**.
  - `validated` : **« Modifier »** · **« Affiner avec l'IA »** (les deux créent une révision ; prévenir « La version actuelle reste en vigueur jusqu'à validation ») · **« Historique »**.
  - `rejected` : **« Modifier »** · **« Affiner avec l'IA »** (le reproposent) · **« Supprimer »**.
  - **« Supprimer »** aussi sur `draft` ; masqué ou désactivé si le processus a des enfants (`409 has_children` → « Supprimez ou déplacez d'abord les sous-processus »).
- `409 parent_not_validated` sur « Valider » → « Le processus parent doit d'abord être validé ».
- Boutons d'édition masqués si l'utilisateur ne peut pas modifier ce processus (`403 forbidden`).

**4. Affiner avec l'IA** — panneau latéral de discussion sur la fiche
- Champ de saisie : « Que faut-il changer ? » → `POST /:id/refine { instruction }`.
- Afficher la réponse comme un message : la liste `changes` (« Ce qui a changé ») et la fiche mise à jour, avec les modifications surlignées (comparer avec la version précédente côté front).
- L'utilisateur enchaîne les consignes ; quand c'est bon, il clique **« Valider »** sur la fiche. Le panneau propose aussi ce bouton sous le dernier message : « C'est bon pour vous ? → Valider ».
- `503 llm_unavailable` → « L'assistant n'est pas disponible, modifiez le processus à la main ».

**5. Historique** — `GET /:id/versions`
- Liste des versions (v3, v2, v1) avec validateur et date. Un clic affiche la version en lecture seule. Comparaison de deux versions côté front (étapes et règles ajoutées ou retirées).

### Chatbot

- Aucun écran à ajouter. Quand l'événement SSE `tool` a `name: "search_processes"`, afficher une puce « Processus consulté » sous la réponse.
