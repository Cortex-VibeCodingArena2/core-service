# bus-factor
Quand l'utiliser — Évaluer la continuité d'un savoir ou d'un processus si son seul relais devient indisponible.

## Démarche

1. Liste les activités critiques du périmètre, leurs livrables et leurs échéances. Lance search_knowledge avec « [activité] procédure mode opératoire propriétaire suppléant accès partagé ».
2. Lance search_knowledge avec « [activité] incident récurrent escalade résolution [équipe] » et « [activité] passation formation binôme validation exercice de reprise ».
3. Relève les documents dont le partage est explicitement restreint, les sujets pour lesquels un seul rôle revient et les incidents dirigés systématiquement vers le même relais. Recherche un contre-exemple et un suppléant autonome.
4. Attribue un score sur 6. Note chaque axe de 0 à 2. Dépendance humaine — plusieurs relais autonomes, relais partiel, relais unique. Documentation — accessible et testée, incomplète, absente ou inaccessible selon les sources. Impact — reportable, perturbation notable, activité critique bloquée.
5. Interprète le total proposé ainsi. De 0 à 2, faible. De 3 à 4, modéré. De 5 à 6, élevé. Si un axe est inconnu, donne la plage possible en comptant de 0 à 2 pour cet axe.
6. Simule « que se passe-t-il si [rôle] part demain ? ». Indique les premières tâches bloquées, leurs échéances, le contournement faisable et le délai de reprise estimé, avec les hypothèses.
7. Propose un binôme, un emplacement partagé approuvé et une exécution supervisée avant de considérer le savoir transféré.

## Format de sortie

Utilise le gabarit suivant. Pose les dix questions sur l'activité sélectionnée.

~~~
## Risque de continuité sur [activité]
| Activité | Signaux observés | Dépendance /2 | Documentation /2 | Impact /2 | Total /6 |
| --- | --- | --- | --- | --- | --- |
| […] | […] | […] | […] | […] | […] |

## Si [rôle] part demain
- Premier blocage et échéance — […].
- Relais, contournement et délai estimé — […].
- Transfert proposé — [responsable, suppléant, livrable, date, exercice de reprise].

## Interview de transfert de connaissances
1. Quel résultat faut-il livrer et à quelle échéance ?
2. Quel événement déclenche l'activité ?
3. Quelles entrées et dépendances faut-il vérifier ?
4. Où trouver la documentation de référence ?
5. Quelles habilitations faut-il demander et à quel rôle ?
6. Comment exécuter le déroulé normal de bout en bout ?
7. Quelles exceptions et erreurs reviennent le plus souvent ?
8. Quels signaux imposent une escalade et vers quel rôle ?
9. Comment vérifier le résultat et revenir à un état stable ?
10. Quel exercice prouvera que le relais peut agir en autonomie ?
~~~

## Sources

Cite chaque affirmation factuelle avec l'étiquette du passage [Sn], juste après la phrase, y compris les signaux utilisés dans le score.
N'invente jamais de source. Utilise les étiquettes fournies par search_knowledge. Pour un texte juridique, cite « Article N du RGPD [Sn] ».
Si aucun passage pertinent n'est trouvé, dis-le et propose de contacter le responsable d'activité ou l'équipe qui coordonne les incidents.

## Garde-fous

- Évalue la fragilité du processus et garde les hypothèses explicites.
- Décris les rôles et préserve les données personnelles et les secrets trouvés dans les passages.
- Signale les procédures et incidents datés. Une visibilité incomplète laisse le partage ou le relais à vérifier.
- Garde la simulation au conditionnel et présente le score comme une aide à la priorisation.
