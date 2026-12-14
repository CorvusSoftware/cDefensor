# Contrats locaux versionnés

Les fichiers JSON Schema Draft 2020-12 sont la source de vérité. Les URI sous https://cdefensor.invalid/contracts/ sont des identifiants locaux, jamais des destinations réseau. Les validateurs doivent enregistrer explicitement les ressources embarquées et refuser les références inconnues. Le premier schéma member_joined est enregistré sous son URI de fichier logique sans modifier son contenu.

## Premier flux de décision et d'action

| Document | Producteur | Garantie |
|---|---|---|
| member_joined v1 | Gateway | Evénement normalisé, identifiant stable |
| member-decision v1 | Guard | Proposition, jamais une autorisation |
| member-action-intent v1 | Gateway | Intention après contrôle d'autorisation, avant mutation |
| member-action-result v1 | Gateway | Résultat observé ou état inconnu |

Le flux synthétique couvre uniquement une proposition de quarantaine ; il n'implémente ni détection de raid, ni quarantaine. Le Gateway seul crée les intentions. Un document valide ne prouve ni l'autorisation, ni l'existence de l'événement ou de la décision référencés.

Les UUID v4 identifient les événements, décisions et actions. Le Gateway conserve le même action_id lors d'une reprise ou d'un retry de la même action logique ; il doit imposer l'unicité durable et réconcilier un résultat inconnu avant toute répétition. Les identifiants Discord restent des chaînes décimales uint64. La révision de politique est un entier positif borné à Number.MAX_SAFE_INTEGER.

Avant exécution, le Gateway doit vérifier la correspondance événement/décision/intention (guild_id, member_id, event_id, decision_id, policy_revision et action proposée), la politique courante, la fraîcheur, les droits et la hiérarchie. Les résultats sont liés à action_id et guild_id. Ces invariants relationnels exigent des contrôles runtime et des contraintes SQL au jalon M03 ; JSON Schema ne peut pas les prouver entre documents. L'état unknown impose une réconciliation, jamais un succès supposé ni un retry aveugle.

Les statuts et codes sont fermés et ne contiennent pas de texte d'exception ni de secret. Le schéma de résultat ne représente que les résultats observés, distincts des états internes pending/reconciled à définir avec la persistance. Les dates sont UTC et validées avec vérification des formats activée. La limite existante de 1024 octets concerne member_joined à la frontière native ; les limites des autres transports seront fixées avant leur activation.

Les fixtures sont synthétiques. La compatibilité de ces trois contrats est testée par le validateur de référence Python, sans appel externe ; leur intégration runtime reste à réaliser lorsqu'un producteur réel existe.

## Politique, incident et snapshot de rôles

- member-policy v1 : paramètres minimaux de raid par serveur et révision. Modes disabled, observe et quarantine ; seuil 2 à 10000 arrivées, fenêtre 1 à 3600 secondes. Ces bornes sont des limites du contrat, pas des valeurs par défaut recommandées. Le mode quarantine n'autorise jamais à lui seul une action. Les compteurs, exemptions et contrôles d'exécution restent à implémenter.
- member-incident v1 : incident initial lié à un événement et une décision, avec même serveur, membre, révision et motif. L'agrégation et la durée de vie persistante seront définies à M03. Un incident ne prouve pas l'attribution d'une attaque.
- role-snapshot v1 : première tranche de capture destinée à Recovery, limitée à 1 à 250 rôles, noms Unicode, position, état managed et bitfield de permissions uint64 sous forme de chaîne (zéro autorisé). Les rôles gérés et @everyone sont conservés comme données, jamais recréés aveuglément. Il ne s'agit pas d'une sauvegarde complète du serveur. Les salons, overwrites, autres attributs et restauration restent à M07.

JSON Schema ne garantit pas les relations entre documents ou l'unicité des role_id. Le consommateur Recovery devra vérifier les identifiants uniques, la cohérence de @everyone (role_id égal à guild_id), les limites en octets et les capacités réelles avant toute utilisation. Le Gateway reste propriétaire de l'autorisation et de l'état Discord. Aucun moteur de raid, incident ou restauration n'est activé par ces schémas.

## Transport local Recovery (prototype M01)

Un processus Go reçoit un unique role-snapshot v1 JSON sur stdin, sans argument utilisateur. La représentation normalisée utilise des entiers JSON sans fraction. Le validateur Go utilise la bibliothèque standard, des contrôles de structure conformes au schéma et des contrôles sémantiques propres à Recovery ; les fixtures partagées servent à détecter les divergences. Il refuse les séquences UTF-16 isolées, les clés inconnues, répétées ou nulles, les IDs répétés et l'absence ou l'incohérence de @everyone. Un succès retourne schema_version=1, guild_id, role_count et sha256 (hexadécimal des octets exacts). Un échec retourne un code fixe sur stderr et une sortie non nulle, sans contenu de snapshot. Le Gateway vérifie serveur attendu et empreinte ; le reçu ne constitue pas une preuve d'autorisation ni une signature. Le chemin de l'exécutable est absolu et fourni par la configuration de confiance, l'environnement enfant est vide. Avant activation en production, une file bornée, la capture autorisée et la gestion du cycle de vie seront nécessaires. Aucun fichier de sauvegarde n'est créé.
