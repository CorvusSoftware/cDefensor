# Politique de sécurité

cDefensor est un projet défensif en développement. Aucune version de production ni durée de support n'est annoncée ici. Consulter la [feuille de route](ROADMAP.md) et le [modèle de menace](docs/THREAT_MODEL.md) pour connaître les limites.

## Signaler une vulnérabilité

Ne jamais publier une vulnérabilité non corrigée, un exploit, un token ou des données de serveur dans une issue ou une pull request publique.

Utiliser le [signalement privé GitHub](https://github.com/CorvusSoftware/cDefensor/security/advisories/new) si cette fonction est disponible. Sinon, demander un canal confidentiel à un mainteneur de [CorvusSoftware](https://github.com/CorvusSoftware), sans divulguer les détails sensibles publiquement.

Inclure dans le rapport privé :

- le commit ou la version concernée ;
- le composant, les préconditions et l'impact potentiel ;
- une reproduction minimale sur un environnement autorisé, avec des données synthétiques ;
- les preuves expurgées et, si possible, une proposition de correction.

Les mainteneurs évaluent les rapports selon leur impact et coordonnent une divulgation responsable. Aucun délai de réponse ni programme de récompense n'est garanti.

## Règles de recherche

Ne tester que des systèmes dont vous disposez de l'autorisation explicite. Éviter les interruptions, la collecte de données réelles et les modifications de serveurs tiers. En cas de fuite de secret, faire révoquer ou renouveler la capacité concernée sans republier le secret.

Les contrôles CI complètent la revue de sécurité ; ils ne constituent pas une certification.
