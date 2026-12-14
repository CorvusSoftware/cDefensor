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

JSON Schema ne garantit pas les relations entre documents ou l'unicité des role_id. Le prototype Recovery vérifie les identifiants uniques, la cohérence de @everyone (role_id égal à guild_id) et les limites en octets. Les capacités réelles de restauration restent à vérifier à M07. Le Gateway reste propriétaire de l'autorisation et de l'état Discord. Aucun moteur de raid, incident ou restauration n'est activé par ces schémas.

## Transport local Recovery (prototype M01)

Un processus Go reçoit un unique role-snapshot v1 JSON sur stdin, sans argument utilisateur. La représentation normalisée utilise des entiers JSON sans fraction. Le validateur Go utilise la bibliothèque standard, des contrôles de structure conformes au schéma et des contrôles sémantiques propres à Recovery ; les fixtures partagées servent à détecter les divergences. Il refuse les séquences UTF-16 isolées, les clés inconnues, répétées ou nulles, les IDs répétés et l'absence ou l'incohérence de @everyone. Un succès retourne schema_version=1, guild_id, role_count et sha256 (hexadécimal des octets exacts). Un échec retourne un code fixe sur stderr et une sortie non nulle, sans contenu de snapshot. Le Gateway vérifie serveur attendu, serveur du document envoyé, nombre de rôles et empreinte ; le reçu ne constitue pas une preuve d'autorisation ni une signature. Le chemin de l'exécutable est absolu et fourni par la configuration de confiance, l'environnement enfant est vide. Avant activation en production, une file bornée, la capture autorisée et la gestion du cycle de vie seront nécessaires. Aucun fichier de sauvegarde n'est créé.

## Ordre, rejeu, idempotence et annulation

Les règles suivantes définissent les invariants de conception M01. Leur implémentation et leurs tests de concurrence/reprise appartiennent à M02/M03/M04.

- Le Gateway attribue event_id une seule fois à un événement normalisé accepté. Les reprises du même événement conservent cet ID via une association durable ou un identifiant source stable lorsqu'il existe. Une séquence Discord n'est comparable que dans sa session/shard ; une nouvelle session n'est pas la continuation numérique de l'ancienne. Pour une arrivée, guild_id, member_id et l'instant de join fiable distinguent les adhésions successives ; en l'absence de preuve suffisante, ne pas dédupliquer deux adhésions distinctes ni sanctionner sur le seul comptage incertain. Un UUID aléatoire regénéré à chaque réception ne constitue pas une déduplication.
- Les timestamps sont des observations UTC, pas une horloge d'ordre globale. Le Gateway traite les opérations sensibles dans un ordre logique par serveur et ressource, sans bloquer tous les serveurs. La file, la mémoire et le nombre de tâches en vol sont bornés ; à saturation, état dégradé et réconciliation, jamais rejet silencieux ni sanction basée sur des compteurs incomplets. Les événements retardés sont réévalués selon l'état actuel ; ils ne rétablissent pas une politique ou une version de ressource plus ancienne.
- Chaque politique est versionnée par serveur. Une modification incrémente sa révision durable dans la même transaction, sans réutiliser une révision. Une décision ou une intention de révision différente de la politique courante doit être invalidée puis réévaluée. Pour les messages, la future révision est liée à guild_id, channel_id et message_id, à l'édition connue et aux champs réellement analysés ; une édition, suppression ou information partielle invalide l'analyse précédente. Vérifier les champs pertinents sur l'état Discord frais avant une sanction ou suppression ; ne pas se fier à un timestamp seul. Aucun contenu brut durable supplémentaire n'est requis par cette règle.
- Le Gateway lie event_id, decision_id, incident_id, action_id, guild_id, cible et politique dans l'état durable. L'unicité d'une action logique est imposée par une clé de portée serveur, incident, type d'action et cible ; plusieurs livraisons concurrentes ne peuvent pas réserver deux actions identiques. Une reprise conserve action_id ; un nouvel effet explicitement distinct doit correspondre à une nouvelle intention. La contrainte et la réservation sont transactionnelles, pas une vérification puis insertion non atomique.
- Avant effet : revalider autorisation, cible, hiérarchie, politique, révision, fraîcheur et exemption ; conserver l'état précédent si réversible. L'intention pending est persistée avant l'appel Discord. Après envoi, une annulation ou interruption ne prouve pas l'absence d'effet : conserver unknown et réconcilier l'état observable. Un résultat succeeded nécessite une preuve de l'effet, failed une preuve de l'échec. Ne répéter une mutation qu'après preuve de non-application et nouvelle autorisation. Les états pending, unknown, succeeded, failed et reconciled restent internes à la persistance ; le schéma result v1 ne décrit que les résultats observés.
- Un arrêt du Gateway cesse d'accepter de nouvelles tâches, annule les traitements sans effet et termine ou enregistre les traitements déjà en vol dans un délai borné. Les réponses tardives de Rust/Go ne peuvent pas créer d'autorisation ; elles sont rejetées si leur contexte n'est plus courant. Aucun replay automatique d'une sanction à partir du seul journal, d'un snapshot ou d'une réponse d'un worker.
- L'ordre entre événements Discord et journal d'audit n'est pas garanti. L'attribution reste une corrélation bornée par cible, acteur, type et fenêtre ; plusieurs candidats plausibles ou données manquantes interdisent la sanction d'un acteur. Une correction indépendante sûre reste soumise à autorisation.

Les contrats actuels couvrent le flux member_joined et la révision de politique. Le futur contrat de message et ses champs de révision seront introduits avec le premier traitement de message, pas comme code mort. Les paramètres temporels opérationnels, capacités de file et durée de rétention des clés seront fixés sur les contraintes de Discord et les mesures de charge, avant activation.

Le contrat member_joined est plat : Guard refuse les clés de premier niveau dupliquées avant validation du schéma. Les objets imbriqués ne sont pas valides pour cette version.
