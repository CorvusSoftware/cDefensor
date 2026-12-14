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
