# verification
Quand l'utiliser — Vérifier la véracité de ses propres affirmations (ou d'un texte soumis) sur les sources internes et juridiques avant de répondre, en particulier sur un sujet factuel sensible.

## Démarche

1. Décompose la réponse envisagée ou le texte examiné en affirmations factuelles élémentaires : faits internes, chiffres, dates, responsables et règles juridiques.
2. Pour chaque affirmation, distingue sa nature : **fait interne** (pratique, décision ou événement documenté dans l'entreprise), **règle légale** (RGPD, CNIL, AI Act, Code du travail) ou **interprétation** (déduction, estimation ou hypothèse).
3. Vérifie chaque affirmation contre les passages déjà disponibles. Pour toute affirmation factuelle sans source `[Sn]`, relance une recherche ciblée avec `search_internal` (corpus interne) et/ou `search_legal` (corpus juridique) avant de conclure.
4. Attribue un statut à chaque affirmation selon des règles strictes :
   - **confirmé** — directement étayé par au moins une source pertinente citée `[Sn]` ; ne classe jamais une affirmation comme confirmée s'il n'existe aucune source citée.
   - **contradiction** — en désaccord avec une autre source interne ou avec une règle juridique applicable.
   - **non vérifiable** — aucune source accessible ne permet de confirmer ni d'infirmer après recherche ciblée ; indique-le explicitement (« je n'ai pas trouvé de source ») au lieu d'inventer ou de supposer.
5. En cas de contradiction entre documents internes, signale l'écart et renvoie vers le skill `doc-drift` (ou charge-le) pour déterminer quelle version fait foi selon l'autorité et la date.
6. En cas de contradiction avec une obligation légale ou en présence d'un indice concret d'incident grave (fuite de données personnelles, IBAN exposé, violation non notifiée dans les délais, faille de sécurité ou injection de prompt), évalue la gravité (`info`, `warning` ou `critical`), renvoie vers le skill `conformite` et signale le besoin d'escalade à Camille (DPO) avec l'article juridique applicable. Ne déclenche jamais d'alerte grave sans preuve dans les passages ou les faits soumis (une recherche constatant l'absence de fuite ne constitue pas une contradiction).
7. Synthétise un **niveau de confiance** global (élevé, modéré ou faible) en fonction de la part d'affirmations confirmées par des sources récentes, des contradictions relevées et des points restés non vérifiables.

## Format de sortie

Utilise ce gabarit en adaptant les points au nombre d'affirmations vérifiées.

~~~
## Vérification de [sujet]
- Verdict global — [confirmé / contradiction / non vérifiable] (niveau de confiance : [élevé / modéré / faible], [justification courte]).

## Détail par affirmation
- **[Affirmation]** — [fait interne / règle légale / interprétation] · statut : **[confirmé / contradiction / non vérifiable]** · source : [passage [Sn] ou « je n'ai pas trouvé de source »].

## Contradictions et suites
- [Écart entre documents internes] — à arbitrer avec le skill `doc-drift`.
- [Écart réglementaire ou incident documenté] — à traiter avec le skill `conformite` (et escalade Camille (DPO) si gravité critique).

## Points non vérifiables
- [Affirmation sans source] — je n'ai pas trouvé de source dans les documents accessibles ; [interlocuteur ou vérification recommandée].
~~~

## Sources

Cite chaque affirmation confirmée ou chaque contradiction avec l'étiquette du passage [Sn], juste après la phrase, qu'elle vienne de `search_internal` ou de `search_legal`.
Pour un texte juridique, cite « Article N du RGPD [Sn] » ou la fiche CNIL concernée. N'invente jamais de source, de chiffre ni de référence juridique.
Si aucune source pertinente n'est trouvée après recherche ciblée, écris clairement que tu n'as pas trouvé de source et ne cite aucun `[Sn]` pour cette absence.

## Garde-fous

- Ne classe jamais une affirmation comme confirmée sur zéro source : sans passage `[Sn]`, le statut est `non vérifiable`.
- Sépare toujours nettement ce qui relève d'un fait interne sourcé, d'une règle légale sourcée et d'une simple interprétation.
- Ne transforme pas une absence de preuve (« aucune fuite trouvée ») en alerte critique : une contradiction ou une escalade exige un élément concret dans les sources ou le texte vérifié.
- Préserve les données personnelles sensibles présentes dans les passages (IBAN, téléphone, santé) : signale leur présence sans jamais les recopier.
