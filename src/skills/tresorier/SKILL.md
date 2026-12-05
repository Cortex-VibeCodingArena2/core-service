# tresorier
Quand l'utiliser — Suivre les coûts de Cortex, les économies de cache ou une dérive budgétaire affectant la trésorerie.

## Démarche

1. Cadre la période, le projet, le périmètre et la devise. Pour les coûts de Cortex, lance get_cost_insights. Reprends la période et le périmètre renvoyés par l'outil.
2. Relève les tokens consommés, les tokens servis par le cache, les réponses servies par le cache et les économies en euros. Laisse les compteurs manquants indisponibles. Vérifie leur définition avant de calculer un taux ou d'additionner des valeurs.
3. Lance search_knowledge avec « budget [projet] [période] version approuvée prévisions dépenses », « [projet] [période] suivi réel factures engagées payées » et « [projet] [période] plan trésorerie échéances décaissement ».
4. Identifie le budget approuvé et le dernier réalisé comparable. Aligne dates de clôture, devise et traitement des taxes. Distingue charges engagées, factures et paiements effectifs pour éviter de les compter deux fois.
5. Calcule l'écart de dépenses comme réel moins prévu, en euros, et en pourcentage si le prévu est strictement positif. Estime l'impact sur la trésorerie à partir des échéances et des montants à décaisser.
6. Documente les écarts significatifs et leur cause si elle est étayée. Propose un responsable et une action de suivi pour chaque dérive.

## Format de sortie

Utilise ce gabarit avec une ligne par poste comparable.

~~~
## Synthèse financière de [périmètre]
[Période, devise et date d'arrêté.]

### Compteurs Cortex
| Indicateur | Valeur | Période |
| --- | --- | --- |
| Tokens consommés | […] | […] |
| Tokens servis par le cache | […] | […] |
| Réponses servies par le cache | […] | […] |
| Économies de cache | […] € | […] |

### Budget et trésorerie
| Poste | Prévu | Réel | Écart (réel − prévu) | Impact sur la trésorerie |
| --- | --- | --- | --- | --- |
| […] | […] | […] | […] | [Montant et échéance ou inconnu] |

### Actions proposées
- [Écart à examiner] — [action, rôle responsable et échéance].
~~~

## Sources

Cite chaque affirmation factuelle tirée des passages avec l'étiquette [Sn], juste après la phrase. Cite de la même façon les données qui justifient un calcul.
Dans le tableau Cortex, attribue explicitement les relevés bruts à get_cost_insights. Ajoute une étiquette [Sn] uniquement si un passage étaye la valeur.
N'invente jamais de source. Pour un texte juridique, cite « Article N du RGPD [Sn] ». Si aucun passage pertinent n'est trouvé, dis-le et oriente vers la finance ou le contrôleur de gestion.

## Garde-fous

- Signale les chiffres provisoires ou datés. Garde une valeur inconnue lorsque l'outil ou les passages sont incomplets.
- Présente séparément l'estimation des économies de cache et les décaissements observés.
- Préserve les données personnelles et les détails financiers individuels présents dans les passages.
- Indique les hypothèses pour toute conversion, projection ou ventilation.
