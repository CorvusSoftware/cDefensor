# Contribuer à cDefensor

Merci de contribuer à la sécurité défensive de Discord. Les corrections, tests, améliorations de documentation et traductions sont les bienvenus.

## Avant de commencer

- Lire les [règles d'ingénierie](AGENTS.md), la [feuille de route](ROADMAP.md) et l'[architecture](docs/ARCHITECTURE.md).
- Consulter les [issues ouvertes](https://github.com/CorvusSoftware/cDefensor/issues) avant de proposer un changement. Discuter des évolutions de périmètre, d'architecture ou de sécurité avant de les implémenter.
- Respecter le [code de conduite](CODE_OF_CONDUCT.md). Signaler toute vulnérabilité selon la [politique de sécurité](SECURITY.md), jamais dans une issue publique.

## Préparer une contribution

1. Créer un fork et le cloner avec une version de Git compatible avec les dépôts SHA-256.
2. Partir de `main` à jour et créer une branche dédiée, par exemple `fix/incident-review` ou `docs/gateway-guide`.
3. Installer les toolchains indiquées par les manifests verrouillés. Suivre le [guide de compilation et de tests](docs/FOUNDATIONS.md).
4. Limiter le changement à un seul objectif. Ajouter les tests de régression adaptés et actualiser la documentation source concernée.
5. Ouvrir une pull request vers `main` en utilisant le modèle proposé. Décrire le résultat, les preuves réellement exécutées et les risques restants.

## Conventions

- Code, identifiants, contrats et commits en anglais ; documentation de pilotage en français. Préserver les catalogues utilisateur fr/en/de.
- Utiliser des messages de commit courts et descriptifs, par exemple `fix: validate policy revision`.
- Aucun tiret cadratin (U+2014), secret, donnée privée, fixture réelle ou dépendance non justifiée.
- Respecter les frontières TypeScript, Rust, Go, Python et SQL. Le Gateway seul détient le token et effectue les mutations Discord.
- Tester avec des données synthétiques, des bases temporaires et Discord simulé. Ne jamais tester sur un serveur réel sans autorisation explicite.
- Maintenir les guides dans `docs/`. Le wiki est généré automatiquement ; ne pas y modifier directement les pages gérées.

## Vérification et revue

Les [contrôles CI](.github/workflows/ci.yml) sont la référence pour les commandes de validation. Exécuter les vérifications pertinentes avant de soumettre. Pour la documentation, vérifier les liens, la typographie et, si nécessaire, la génération du [wiki](docs/WIKI.md).

Un échec doit être expliqué et corrigé, jamais masqué. Indiquer clairement les tests non exécutés. Une CI verte ne garantit ni l'absence de vulnérabilité ni l'aptitude à la production.

Les mainteneurs peuvent demander des modifications, découper une proposition ou la refuser si elle sort du périmètre.

## Licence

En proposant une contribution, vous confirmez disposer des droits nécessaires pour la soumettre sous la [GNU AGPL v3.0](LICENSE) (AGPL-3.0-only). Préserver les mentions et licences des composants tiers ; ne pas importer de code incompatible.
