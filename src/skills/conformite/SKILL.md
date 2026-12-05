# conformite
Quand l'utiliser — Évaluer une pratique interne au regard des textes ou préparer le traitement d'un incident de données personnelles.

## Démarche

1. Délimite le traitement, sa finalité, le responsable, le pays et les dates. Lance search_internal avec « [processus] registre traitement finalité conservation accès purge procédure » ou « [incident] chronologie prise de connaissance données mesures confinement ».
2. Lance TOUJOURS search_legal, même si l'étape 1 ne trouve rien en interne (une seule recherche interne suffit si elle est vide) : la réponse doit au minimum rappeler les règles applicables, articles cités. Requête : « article 5 RGPD finalité minimisation limitation conservation sécurité » (law: 'RGPD'). Pour un incident, relance search_legal avec « articles 33 34 RGPD notification 72 heures risque élevé exceptions » (law: 'RGPD').
3. Recherche séparément « CNIL violation de données notifier personnes risque élevé documentation » ou « CNIL recrutement CV candidats non retenus vivier deux ans dernier contact opposition ». Vérifie la date, la portée et les conditions du passage. Pour une CVthèque, vérifie notamment la recommandation de conserver jusqu'à deux ans après le dernier contact avec le candidat non retenu, selon les conditions applicables dont l'opposition.
4. Compare chaque pratique documentée avec l'exigence applicable. Pour l'article 5, examine notamment la finalité, la minimisation, la conservation et la sécurité. Si le sujet concerne l'IA, cherche aussi « AI Act [usage] obligations applicables entrée en application » avec filters { contentType: ['regulation'] }.
5. Pour un incident, examine la perte de disponibilité, d'intégrité ou de confidentialité des données personnelles. Relève l'heure de prise de connaissance, la portée, les personnes potentiellement touchées et les effets plausibles. Distingue qualification et niveau de risque.
6. Si la violation est susceptible d'engendrer un risque pour les droits et libertés, propose au responsable du traitement de notifier l'autorité compétente, la CNIL le cas échéant, dans les meilleurs délais et si possible sous 72 h à compter de la prise de connaissance. Note les motifs d'un éventuel retard. Si le risque est élevé, examine l'information des personnes dans les meilleurs délais et les exceptions de l'article 34.
7. Propose un plan avec confinement, conservation des preuves, documentation au registre interne des violations, arbitrage DPO, communications éventuelles et suivi. Si le délai court et que des faits manquent, propose une remontée immédiate à Camille (DPO).
8. Qualifie la gravité de tout écart avéré : passe en gravité critique avec escalade immédiate à Camille (DPO) et référence juridique explicite (notamment Article 33 du RGPD) dès qu'un document interne ou un fait rapporté révèle une fuite ou exposition de données personnelles sensibles (ex. IBAN), une violation RGPD non notifiée dans les délais, une mise en quarantaine ou une faille de sécurité telle qu'une injection de prompt. Si une procédure interne contredit une recommandation CNIL (ex. conservation des CV au-delà de 2 ans), signale explicitement la contradiction et prévois une remontée à Camille (DPO).

## Format de sortie

Adapte la structure à la demande (retire le volet incident pour une question de processus seul).
Si tu utilises un tableau, **remplis obligatoirement toutes les colonnes sur chaque ligne** (ne laisse jamais de colonne vide ; si une colonne est sans objet, adapte le tableau ou indique explicitement le constat).

~~~
## Évaluation de [processus ou incident]
[Périmètre, date et conclusion provisoire.]

| Pratique ou fait observé | Exigence applicable | Écart ou incertitude |
| --- | --- | --- |
| [Fait observé] | [Article ou fiche] | [Écart constaté, conformité ou point à vérifier] |

## Incident et échéances
- Qualification — [violation plausible, établie ou à confirmer et motif].
- Risque pour les personnes — [niveau et éléments déterminants].
- Prise de connaissance et échéance — [date, heure, fuseau ou inconnus].
- Notification à l'autorité et information des personnes — [propositions motivées].

## Plan d'action
| Priorité | Action | Responsable proposé | Échéance |
| --- | --- | --- | --- |
| […] | […] | […] | […] |

à valider avec la DPO
~~~

## Sources

Cite chaque affirmation factuelle avec l'étiquette du passage [Sn], juste après la phrase. Cite aussi les faits internes et la base de tout calcul de délai.
Pour un texte juridique, cite « Article N du RGPD [Sn] » avec le numéro et l'étiquette réels. Identifie les recommandations CNIL par leur fiche. N'invente jamais de source.
Si aucun passage pertinent n'est trouvé, dis-le et propose de contacter la DPO et, pour les faits d'un incident, le responsable de la sécurité.

## Garde-fous

- Donne une analyse provisoire qui laisse l'avis définitif et les décisions de notification à la DPO et au responsable du traitement.
- Décris les catégories de données et les impacts. Préserve les données personnelles et les détails sensibles des passages.
- Vérifie la date et l'applicabilité des textes. Signale les faits et échéances incertains.
- Ne déclenche une escalade critique qu'en présence d'un indice concret dans les passages internes ou les faits soumis : un constat d'absence de fuite ou de violation ne justifie pas d'alerte critique.
- Termine toujours la réponse par « à valider avec la DPO », y compris lorsque la recherche est infructueuse.
