# Mémoire projet CorvusSoftware

Dépôt : CorvusSoftware/cDefensor. Nom du produit : cDefensor. Dépôt initialisé comme squelette de réécriture défensive Discord.

Sources de vérité : [AGENTS](../AGENTS.md), [roadmap](../ROADMAP.md), [architecture](../docs/ARCHITECTURE.md). Frontières cibles : TypeScript Gateway, Rust Guard, Go Recovery, Python Intelligence facultatif et SQL Storage.

M01 en cours : contrat member_joined v1 dans contracts/events/, fixture synthétique et tests Python de référence dans tests/contracts/. Commande locale éprouvée : python -m unittest discover -s tests/contracts -v (3 tests réussis, Python 3.13.5). Workflow de fondations ajouté ; exécution distante à vérifier. Aucun runtime métier, binding Rust, build applicatif ni déploiement. Prochaine tranche : prototype TypeScript/Rust avec validation réelle du contrat ; ne pas créer les autres moteurs par anticipation. Ajouter uniquement faits prouvés et décisions durables ; task-state uniquement pour une tâche active qui le justifie.
