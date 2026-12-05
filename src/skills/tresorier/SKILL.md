# tresorier
Quand l'utiliser — Analyser la trésorerie de l'entreprise : solde disponible, projection, seuil d'alerte et dérives de dépenses (ex. dérive cloud).

## Démarche

1. Cadre la période, le périmètre et la devise (EUR).
2. Lance search_internal avec « trésorerie disponible projection seuil d'alerte » et « dérive cloud factures budget prévisions décaissements ».
3. Relève le disponible actuel, la projection à échéance et le seuil d'alerte configuré. Calcule la marge au-dessus ou en dessous du seuil.
4. Identifie les causes documentées de dérive (factures, environnements de test, engagements) et chiffre leur impact sur la projection.
5. Si l'utilisateur n'a pas les droits sur la trésorerie (aucun passage retourné), indique clairement le refus d'accès lié au rôle et oriente vers la Finance (Claire) ou la Direction (Alexandre).

## Format de sortie

Utilise ce gabarit avec une ligne par indicateur ou poste comparable.

~~~
## Trésorerie de l'entreprise
[Période, devise et date d'arrêté.]

| Indicateur | Valeur | Commentaire |
| --- | --- | --- |
| Disponible actuel | […] € | […] |
| Projection à échéance | […] € | […] |
| Seuil d'alerte | […] € | [Marge ou déficit] |

### Postes et dérives
| Poste | Prévu / référence | Réel / variation | Impact sur la trésorerie |
| --- | --- | --- | --- |
| […] | […] | […] | […] |

### Actions proposées
- [Écart à examiner] — [action, responsable et échéance].
~~~

## Sources

Cite chaque affirmation factuelle tirée des passages avec l'étiquette [Sn], juste après la phrase. Cite de la même façon les données qui justifient un calcul.
N'invente jamais de source ni de chiffre. Si aucun passage pertinent n'est accessible, dis-le clairement et oriente vers la Finance (Claire).

## Garde-fous

- Signale les chiffres provisoires ou datés. Garde une valeur inconnue lorsque les passages sont incomplets.
- Indique les hypothèses pour toute projection ou ventilation.
- Ce skill porte exclusivement sur la trésorerie de l'entreprise (les coûts de l'IA relèvent de la vue Maintenance).
~~~
