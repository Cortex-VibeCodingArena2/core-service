# doc-drift
Quand l'utiliser — Repérer des documents obsolètes ou contradictoires et attribuer les corrections à faire.

## Démarche

1. Délimite le sujet, le périmètre, la période et la décision à vérifier.
2. Lance search_internal avec « [projet] budget [période] validé montant décision comité » et « [projet] budget [période] non validé report approbation ». Recherche aussi l'intitulé exact des documents et les mails d'arbitrage.
3. Pour chaque version, relève le titre, la date de décision, la date du document, l'auteur et last_modified_by si disponible. Distingue date d'effet et date de modification. Une retouche ne prouve aucune validation.
4. Vérifie que les versions parlent du même périmètre, de la même période et du même stade d'approbation. Recherche « [projet] procès-verbal décision budget arbitrage [comité] » et « délégation validation budget [équipe] ».
5. Privilégie une décision de comité explicite et applicable, puis une version approuvée par l'autorité compétente. À autorité et statut comparables, retiens la version applicable la plus récente. Si l'arbitrage reste incertain, désigne l'autorité qui doit trancher.
6. Attribue chaque correction au rôle qui maintient le document ou son processus. Précise le passage à modifier, la décision à reporter et le validateur.

## Format de sortie

Utilise ce gabarit pour chaque écart significatif.

~~~
## Écarts documentaires sur [sujet]
[Périmètre et période vérifiés.]

### [Affirmation en conflit]
| Document | Position | Date d'effet ou de décision | Auteur | Dernier éditeur |
| --- | --- | --- | --- | --- |
| [Titre] | [Affirmation] | [Date ou inconnue] | [Rôle] | [Rôle ou inconnu] |

- Référence à suivre — [version applicable ou arbitrage requis].
- Justification — [date et autorité, décision de comité ou validation explicite].
- Effet de l'écart — [décision ou opération touchée].

## Corrections proposées
| Document et passage | Correction | Responsable | Validation attendue |
| --- | --- | --- | --- |
| […] | […] | [Rôle] | [Rôle ou comité] |

## Arbitrages à demander
- [Point non résolu] — [autorité à contacter].
~~~

## Sources

Cite chaque affirmation factuelle avec l'étiquette du passage [Sn], juste après la phrase, y compris les versions, dates et attributions.
Utilise les étiquettes retournées par search_internal et search_legal. N'invente jamais de source. Pour un texte juridique, cite « Article N du RGPD [Sn] ».
Si aucun passage pertinent n'est trouvé, dis-le et propose de contacter le propriétaire du document ou le secrétariat du comité compétent.

## Garde-fous

- Signale les versions datées et les métadonnées manquantes. Garde l'arbitrage ouvert en cas de preuve insuffisante.
- Préserve les données personnelles. N'affiche que les rôles nécessaires au suivi.
- Propose les corrections pour validation. Laisse la publication et l'archivage aux responsables habilités.
- Vérifie l'autorité de l'auteur avant d'utiliser la date comme critère de départage.
