# Mémoire projet CorvusSoftware

Dépôt : CorvusSoftware/cDefensor. Nom du produit : cDefensor. Dépôt initialisé comme squelette de réécriture défensive Discord.

Sources de vérité : [AGENTS](../AGENTS.md), [roadmap](../ROADMAP.md), [architecture](../docs/ARCHITECTURE.md). Frontières cibles : TypeScript Gateway, Rust Guard, Go Recovery, Python Intelligence facultatif et SQL Storage.

M01 en cours : contrat member_joined v1 dans contracts/events/, fixture synthétique et tests Python de référence dans tests/contracts/. Commande locale éprouvée : python -m unittest discover -s tests/contracts -v (3 tests réussis, Python 3.13.5). CI de la première tranche vérifiée sur main : Ubuntu 24.04, Python 3.13.5, 3 tests ; le dépôt utilise Git SHA-256, checkout natif avec vérification de GITHUB_SHA. Deuxième tranche M01 : prototype N-API Linux TypeScript/Rust avec schéma JSON canonique, taille maximale 1024 octets et erreurs fixes. Premier build natif distant, Clippy, formatage et 3 tests d'intégration réussis. Cargo.lock produit par ce build puis versionné ; la CI finale impose --locked. Commandes dans README.md. Revalidation du commit verrouillé requise avant fusion. Aucun runtime métier ni déploiement. Ne pas créer les autres moteurs par anticipation. Ajouter uniquement faits prouvés et décisions durables ; task-state uniquement pour une tâche active qui le justifie.
