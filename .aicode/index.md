# Mémoire projet CorvusSoftware

Dépôt : CorvusSoftware/cDefensor. Nom du produit : cDefensor. Dépôt initialisé comme squelette de réécriture défensive Discord.

Sources de vérité : [AGENTS](../AGENTS.md), [roadmap](../ROADMAP.md), [architecture](../docs/ARCHITECTURE.md). Frontières cibles : TypeScript Gateway, Rust Guard, Go Recovery, Python Intelligence facultatif et SQL Storage.

M01 : sept critères techniques couverts, PR #9 fusionnée, CI push/PR verte (20 tests ; Go stdlib 1.26.12 explicitement couvert, aucun avis signalé). Revue indépendante non disponible et fuzzing approfondi à M10. Prototypes Linux TypeScript/Rust N-API (1024 octets) et Go local (512 Kio, 5 s, reçu SHA-256), 7 contrats versionnés, référence benchmark dans README.md. Git SHA-256 : checkout natif et vérification de GITHUB_SHA ; runner Ubuntu 24.04 ; Python 3.13.5 seulement pour tests ; Node 24.20.0, TypeScript 5.9.3, Rust selon rust-toolchain.toml, Go 1.26.12. Lockfiles npm/Cargo ; Gitleaks et OSV épinglés par SHA-256 ; ScanGoModVersion = true obligatoire et contrôle de la version effective.

M02 en cours : première migration 001_guilds.sql et stockage Node SQLite sans dépendance externe ; vérifications d'intégrité, WAL, transaction de migration, contraintes uint64, requêtes paramétrées. Commande check:storage avec CDEFENSOR_DATA_DIR (défaut /data). Quatre tests locaux réussis sur Node 22.16.0 et TypeScript 5.8.3 ; CI versions épinglées requise. Prochaine tranche : configuration du token, prévention de lancement concurrent et connexion Discord simulée. Aucun runtime Discord, sanction ou déploiement. Ajouter uniquement faits prouvés et décisions durables.
