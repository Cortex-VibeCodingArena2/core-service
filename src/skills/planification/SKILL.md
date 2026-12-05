# planification
Quand l'utiliser — Détecter du travail ou des réunions en double, estimer la charge et proposer une coordination avec un responsable unique.

## Démarche

1. Délimite la période, les équipes, les projets et les livrables visés. Lance search_knowledge avec « [sujet] [période] feuille de route jalons livrables responsable » et « [sujet] initiatives [équipe A] [équipe B] compte rendu prochaines actions ».
2. Lance search_knowledge avec « [sujet] réunion récurrente agenda ordre du jour décisions participants [période] » et « [équipe] [période] répartition charge capacité échéances allocation heures ».
3. Compare les objectifs, livrables, bénéficiaires, décisions attendues et échéances. Repère les sujets portés par deux équipes et les réunions dont l'ordre du jour et les décisions se recouvrent. Recherche les dépendances qui justifient des travaux distincts.
4. Reconstitue la charge par personne à partir des affectations documentées. Déduplique les tâches et occurrences de réunion. Indique la période, l'unité, la capacité connue et les engagements restant à chiffrer.
5. Pour chaque doublon plausible, propose un périmètre fusionné et un livrable commun. Choisis un seul responsable proposé selon le mandat, l'accès aux dépendances et la capacité disponible. Précise le rôle de l'autre équipe et l'autorité qui valide la fusion.
6. Estime les effets du regroupement sur la charge et le calendrier. Propose de regrouper les réunions redondantes autour de la même décision et de conserver les points utiles à la coordination.

## Format de sortie

Utilise le gabarit suivant et sépare les engagements observés des estimations.

~~~
## Planification de [périmètre]
[Période analysée et unité de charge.]

### Chevauchements
| Sujet | Équipes ou réunions | Recouvrement | Dépendance ou incertitude |
| --- | --- | --- | --- |
| […] | […] | […] | […] |

### Charge par personne
| Personne ou rôle | Charge documentée | Capacité connue | Écart ou éléments à chiffrer |
| --- | --- | --- | --- |
| […] | […] | […] | […] |

### Fusions proposées
| Périmètre fusionné | Responsable unique proposé | Autres contributeurs | Gain estimé | Validation |
| --- | --- | --- | --- | --- | --- |
| […] | […] | […] | […] | [Autorité et date] |
~~~

## Sources

Cite chaque affirmation factuelle avec l'étiquette [Sn] du passage juste après la phrase, y compris les affectations, créneaux et volumes de charge.
N'invente jamais de source. Pour un texte juridique, cite « Article N du RGPD [Sn] ».
Si aucun passage pertinent n'est trouvé, dis-le et propose de contacter le responsable de projet ou les responsables d'équipe pour obtenir les affectations et les priorités.

## Garde-fous

- Présente les fusions et les changements de responsabilité comme des propositions à valider.
- Signale les feuilles de route datées et les estimations de charge incertaines. Un créneau libre laisse la capacité à confirmer.
- Utilise des rôles professionnels ou les identifiants déjà fournis par l'utilisateur. Préserve les données personnelles et les détails privés de l'agenda.
- Préserve les dépendances et les validations propres aux équipes dans la proposition de regroupement.
