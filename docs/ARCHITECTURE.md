# Architecture cible de cDefensor

Statut : cible de conception. Pour distinguer les composants effectivement implémentés des objectifs futurs, consulter la feuille de route et les guides techniques. Le produit est un bot de défense Discord, pas un outil d'attaque ni un bot communautaire.

## Frontières et dépendances

| Composant | Langage | Possède | Ne possède pas |
|---|---|---|---|
| apps/gateway | TypeScript | Discord.js envisagé, événements, commandes, authorization, enforcement, orchestration, accès SQL | règles de détection dupliquées |
| engines/guard | Rust | règles déterministes, fenêtres, signaux, corrélation, propositions | token, réseau Discord, mutations SQL |
| tools/recovery | Go | validation/archives, intégrité, stockage, plan de restauration | token Discord, écriture métier SQL |
| workers/intelligence | Python | analyse facultative et évaluation | décision d'autorité, sanction, token |
| database | SQL | migrations, contraintes, requêtes, transactions | runtime indépendant |

Flux : Discord -> Gateway -> Guard -> Gateway (autorisation + intention SQL + action Discord + résultat SQL). Python est consulté tardivement si activé. Go reçoit snapshots normalisés ou copie DB cohérente et retourne archive/plan ; Gateway revalide puis exécute. Le Gateway seul détient les capacités Discord. Les contrats et fixtures sont communs, la logique ne l'est pas. Les accès SQL passent par un propriétaire unique ; la base n'est pas un bus de messages.

## Contrats

Source canonique à définir dans contracts/ : schémas versionnés, modèles générés seulement si bénéfice démontré. Identifiants Discord et bitfields en chaînes décimales, temps UTC, version de politique et révision de message, correlation/action IDs, code d'erreur structuré, taille et délai limites. Entrées non fiables validées aux frontières, champs inconnus traités selon version. Un résultat externe est une proposition jamais une autorisation. Pas de pourcentage de confiance non calibré.

## Topologie initiale

Une instance Gateway et un volume persistant SQLite ; Rust intégré localement si prototype N-API valide ; Go exécutable local déclenché sur demande/file bornée ; Python optionnel isolé, absent du chemin critique. Pas de Redis, broker, Kubernetes, réseau interne complexe ou deuxième instance par défaut. Secrets accessibles seulement au processus concerné ; ne pas transmettre l'environnement complet aux enfants. Limiter ressources, temps et tailles ; traiter indisponibilité et arrêt. Tous les modules doivent être remplaçables via contrat sans dupliquer les règles.

## État et résilience

Etat transitoire borné : fenêtres, caches et réservations courtes. Etat durable : configuration, actions, incidents, intentions, états précédents des permissions, snapshots et workflows actifs. Une mutation Discord n'est pas atomique avec SQL : intention, résultat, état inconnu et réconciliation. Isolation par serveur, révisions et déduplication, ordre utile par serveur/ressource sans bloquer tous les serveurs. Attribution ambiguë ne permet pas de sanction acteur. Actions de correction séparées des exemptions de sanctions. En cas de panne, fail-closed pour actions sensibles et état dégradé visible.

## Menaces et limites

Compte/admin compromis, flood, événement forgé ou obsolète, permissions manquantes, erreur d'attribution, entrée non fiable, cross-tenant, replay, perte de données, archive malveillante, fuite de secret, IA non fiable, dépendance compromise. Voir [modèle de menace](THREAT_MODEL.md) pour les contrôles, preuves attendues et risques résiduels ; tests négatifs à chaque jalon. Les protections Discord sont best-effort après événement ; les rôles supérieurs au bot, quotas et ressources non restaurables limitent la réponse. Pas de collecte intrusive ni de contenu brut en logs par défaut.

## Décisions et changements

ADR dans docs/adr/ seulement pour décision réelle coûteuse à inverser : contexte, alternatives, décision, conséquences, preuves. Ne pas dupliquer ROADMAP ou AGENTS. Toute nouvelle dépendance, service, langage ou modification de frontière requiert un besoin concret et une validation. Les dossiers vides sont des repères, pas des obligations d'implémenter.
