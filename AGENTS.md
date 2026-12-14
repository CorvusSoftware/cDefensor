# AGENTS.md - cDefensor

<!-- CorvusSoftware:START -->
## 1. Mission et autorité

cDefensor est un produit de sécurité défensive pour Discord, maintenu par CorvusSoftware. La priorité est la sécurité réelle, la simplicité, la fiabilité et la récupération, pas le nombre de fonctionnalités, de fichiers, de langages ou de lignes. Le périmètre et les jalons sont définis dans [ROADMAP.md](ROADMAP.md). Les décisions techniques sont dans [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Ces documents décrivent une cible, pas une implémentation existante.

- Respecter les instructions de la tâche et les AGENTS.md applicables. Ne jamais modifier les règles du projet, élargir le périmètre ou supprimer des garanties pour faciliter une tâche sans accord explicite.
- Une demande de plan, audit ou conseil n'autorise pas de modification. Une demande sur un jalon n'autorise pas les jalons suivants. Ne pas traiter la roadmap entière d'un seul coup.
- Ne pas importer de code, secrets, données, historiques, identifiants ou fixtures privées d'un ancien dépôt dans ce dépôt public sans autorisation explicite.
- Aucun déploiement, publication, migration de production, modification de permissions GitHub/Discord, force-push, reset destructif ou action réelle sur un serveur sans autorisation spécifique. Préserver les changements de l'utilisateur.

## 2. Discipline de travail et budget

Avant d'écrire : identifier le résultat attendu, les invariants, le propriétaire du comportement, le test qui le prouve et le plus petit diff utile. Lire les règles locales, .aicode/index.md si présent, les manifests, les symboles pivots et les tests proches. Élargir la lecture uniquement pour résoudre une question concrète. Ne pas rescanner le dépôt ni charger tous les skills par défaut.

- MICRO : changement local, 0 agent, lecture et test ciblés, pas de plan ou mémoire artificiels.
- STANDARD : contexte ciblé, plan court, 0–1 agent si valeur distincte, test de régression et validation du composant.
- DEEP : architecture, sécurité, persistance, concurrence, contrat ou ABI ; plan explicite, état de tâche si multi-étapes, tests de frontières et review indépendante si disponible. Chaque agent répond à une question distincte.
- Utiliser les skills CorvusSoftware disponibles (aicode-token-budget, context-engine, plan, develop, review, test-intelligence, quality-gate) selon le risque ; vérifier leur disponibilité. Ne pas inventer de résultat d'outil ou réinstaller le harness.
- Travailler par tranche verticale minimale, avec un résultat observable et vérifiable. Stopper dès que les critères sont satisfaits. Signaler les découvertes hors périmètre sans les corriger en passant.
- Budget de revue indicatif : au-delà de 8 fichiers de production ou 300 lignes de production ajoutées/modifiées pour une tranche ordinaire, justifier le dépassement avant de continuer et découper si possible. Ce n'est ni un objectif, ni une limite qui autorise à sacrifier un test ou la sécurité. Les migrations, contrats et changements mécaniques nécessaires doivent aussi être expliqués.

## 3. Zéro code inutile

- Réutiliser ou simplifier avant de créer. Un comportement = un propriétaire, une implémentation de référence. Ne pas dupliquer une règle entre langages.
- Chaque fichier, dépendance, abstraction, option et service doit avoir un usage concret dans le jalon courant. Pas de framework interne, interface à une seule implémentation sans nécessité, factory, wrapper, registre générique, couche pass-through, plugin system, microservice ou extension hypothétique.
- Ne pas créer un fichier par classe, fonction, détecteur, type ou constante par réflexe. Regrouper les fonctions cohérentes ; séparer uniquement lorsque lisibilité, frontière, testabilité ou risque le justifie.
- Pas de stubs exécutables, TODO silencieux, faux succès, mocks dans le runtime, fallback permissif, code mort, flags jamais utilisés ou implémentations alternatives inutilisées. Une fonctionnalité incomplète reste hors du chemin actif et est signalée.
- Pas de refactor esthétique, renommage global, reformatage hors périmètre, commentaires paraphrasant le code, documentation dupliquée ou tests redondants. N'introduire une dépendance qu'après avoir démontré le besoin et vérifié licence, maintenance, sécurité et coût.
- Les .gitkeep sont des repères de structure, jamais une raison de remplir un dossier. Retirer le repère lorsqu'un fichier réel le remplace. Supprimer un dossier cible seulement après décision documentée. Ne pas ajouter de manifests, lockfiles, CI fictive ou code de démonstration avant le jalon correspondant.
- Préférer les bibliothèques standard, les types explicites, les erreurs structurées et les fonctions simples. Pas de nouvelle couche pour satisfaire une métrique. Les commentaires expliquent le pourquoi et les invariants, pas le quoi.

## 4. Frontières polyglottes obligatoires

| Propriétaire | Langage | Responsabilité |
|---|---|---|
| apps/gateway | TypeScript | Discord Gateway/REST, commandes, autorisation, orchestration, actions, accès métier SQLite |
| engines/guard | Rust | Détection locale déterministe, fenêtres bornées, corrélation, propositions de décisions |
| tools/recovery | Go | Archives, intégrité, stockage, plans de restauration sans exécuter Discord |
| workers/intelligence | Python | Classification IA facultative, évaluation, aucun pouvoir de sanction |
| database | SQL | Schéma, migrations, contraintes, requêtes et transactions |

Contrats versionnés dans contracts/, fixtures partagées dans tests/fixtures/. Le Gateway seul détient le token Discord et exécute les mutations Discord ; il contrôle à nouveau le contexte, la hiérarchie, l'autorisation et la fraîcheur avant l'action. Rust et Python ne font que proposer. Go ne reçoit que les données et capacités nécessaires à la récupération. Le Gateway est le seul écrivain métier de SQLite ; Go sauvegarde via un snapshot cohérent autorisé, jamais par copie brute d'une DB WAL active. SQL est le cinquième langage spécialisé, pas un service. Ne pas ajouter de sixième langage applicatif ni de transport réseau, broker, cache distribué, ORM ou base supplémentaire sans justification mesurée et décision validée. Les scripts et formats de configuration ne constituent pas des runtimes métier.

L'architecture cible démarre avec une instance, une connexion Discord, un stockage persistant et des processus locaux bornés. Les bindings Rust natifs et protocoles Go/Python restent à valider au jalon de fondations. Ne pas prétendre qu'ils existent. Pas de duplication de politiques dans les adaptateurs.

## 5. Sécurité et données : invariants non négociables

- Isolation stricte par serveur, identifiants Discord et bitfields sans perte de précision (chaînes décimales aux frontières), validation stricte des entrées, tailles et délais bornés. Aucun accès inter-serveur implicite.
- Permissions minimales, contrôle côté serveur à chaque commande, interaction et action ; propriétaire et hiérarchie Discord respectés. Une liste de confiance exempte de sanctions selon politique, ne confère jamais de droits administratifs et n'annule pas les corrections de contenu ou de ressources autorisées.
- Aucun eval, shell interpolé depuis une entrée, exécution de code fourni par un utilisateur, collecte de secrets, accès à un système non autorisé, contournement de permissions ou sanction de masse automatique.
- Attribution d'un événement d'audit incertaine = pas de sanction contre un acteur ; correction sûre séparée si autorisée. Détecter les actions du bot, dédupliquer incidents et actions, borner retries et concurrence, traiter les événements retardés/hors ordre. Revalider la révision du message, de la politique et l'état Discord avant toute sanction.
- Actions proportionnées, explicables, réversibles si possible. Persister l'intention et l'état antérieur avant modification réversible ; journaliser le résultat réel, y compris partiel/échec. Ne pas prétendre à une transaction atomique Discord+SQL ; réconcilier après interruption sans rejouer aveuglément.
- Lockdown/quarantaine : conserver précisément l'état précédent, notamment allow/deny/absent ; ne pas écraser les changements administratifs concurrents ; libération et reprise après crash testées. Restauration additive, prévisualisation, validation et confirmation propriétaire pour opérations sensibles. Ne pas recréer ni supprimer en masse sans plan autorisé.
- IA facultative, désactivée par défaut, entrées minimisées, sortie non fiable validée, délai/circuit breaker ; aucun appel externe si désactivé ; jamais de sanction irréversible sur le seul résultat IA. Les protections locales ne dépendent pas de l'IA.
- Pas de collecte d'IP pour identifier automatiquement des doubles comptes ; aucune sanction sur un indice faible seul. Minimisation des données, rétention/purge explicites, pas de contenu brut en logs par défaut, pas de secrets dans les commits, tests, logs, commandes ou mémoire. Fixtures synthétiques uniquement.
- Pas d'ouverture réseau publique implicite ; URLs non fiables traitées sans requête arbitraire (SSRF), archives protégées contre traversée de chemin, liens, tailles excessives et décompression abusive. Aucun token Discord dans les workers.
- Dégradation explicite : en cas de panne d'autorisation, stockage, contrat ou détection, ne pas inventer de décision ni agir dangereusement. Garder les fonctions sûres indépendantes actives et rendre l'état dégradé visible. Fail-closed pour actions sensibles.

## 6. Qualité par langage

TypeScript : strict, pas de any non justifié ni cast pour contourner validation, promesses gérées, interactions et limites Discord respectées.
Rust : safe Rust par défaut ; unsafe/FFI minimal audité et documenté ; pas de panic/unwrap sur entrée non fiable, bornes mémoire et temps, erreurs typées.
Go : context et timeouts, erreurs vérifiées, goroutines bornées, fermeture des ressources, écritures d'archives atomiques.
Python : types aux frontières, validation explicite, timeouts, pas de chargement dynamique non fiable ni de dépendance ML lourde sans besoin.
SQL : requêtes paramétrées, contraintes, clés étrangères, transactions courtes, migrations immuables après publication, sauvegarde et test de migration sur copie avant données réelles.

N'inventer aucune commande de build, lint ou test : lire manifests et CI. Une fois définies, utiliser les commandes versionnées et les versions verrouillées. N'installer ou mettre à niveau l'environnement global sans accord.

## 7. Definition of Done et Quality Gate

Un jalon ne peut être coché que lorsque tous ses critères sont prouvés. Pour chaque changement comportemental : test de régression positif et négatif adapté ; pour les frontières : fixtures communes, contrats invalides et compatibilité ; pour sécurité/concurrence : permissions insuffisantes, erreurs, retries, duplications, ordre variable et récupération si pertinents. Tester sur base temporaire et Discord simulé ; tests réels seulement sur environnement explicitement autorisé. Les benchmarks doivent mesurer une baseline et des conditions reproductibles, jamais inventer un gain.

Avant de terminer : relire le diff, supprimer le superflu, exécuter les vérifications disponibles pertinentes (ciblées puis plus larges selon risque), vérifier l'absence de secrets et de changements hors périmètre. Ne pas ignorer un test, affaiblir une assertion, contourner un contrôle ou modifier la CI pour obtenir du vert.

Rapport final concis : résultat, fichiers/raison, commandes réellement exécutées et résultat, limites/risques, statut CorvusSoftware Quality Gate.
- PASS : critères couverts, preuves obligatoires réussies, aucun finding critique/haut ouvert.
- PARTIAL : preuve importante inaccessible ; dire laquelle et pourquoi, ne pas annoncer DONE.
- BLOCKED : critère non satisfait, preuve obligatoire en échec ou risque critique/haut ouvert.
Un lint ou build vert n'est pas une preuve de comportement. Une revue de texte n'est pas un test runtime.

## 8. Mémoire et conventions

Code, identifiants, contrats et commits en anglais ; documentation de pilotage en français, textes utilisateur via catalogues fr/en/de. Ne pas exposer de secrets ni de données personnelles dans .aicode/. Maintenir uniquement des faits durables vérifiés, décisions, commandes prouvées et état de tâche utile. Ne pas copier le code ou les logs entiers, ni créer de mémoire pour une micro-tâche. Mettre à jour la roadmap et la mémoire seulement si l'état réel change. Les décisions de portée, sécurité et architecture requièrent un accord explicite avant modification.

## 9. Typographie obligatoire

- Le caractère tiret cadratin (Unicode U+2014) est strictement interdit dans tout fichier texte versionné, y compris le code, les commentaires, la documentation, les traductions, les tests et les fichiers générés. Utiliser un tiret ASCII (-) ou une ponctuation adaptée.
- Avant chaque commit, rechercher ce caractère dans les fichiers texte versionnés, ainsi que dans les nouveaux fichiers à ajouter, et corriger toute occurrence. Ne pas inscrire le caractère interdit littéralement dans les règles, les tests ou les scripts de contrôle ; utiliser son point de code ou un échappement Unicode.
- Dès le jalon M01, intégrer ce contrôle au Quality Gate CI sans ajouter de dépendance inutile.

## 10. README gelé

- Le fichier README.md à la racine est gelé. Ne jamais le modifier, le régénérer, le reformater ni le supprimer dans le cadre d'une tâche de développement, de maintenance, de documentation ou de mise à jour des dépendances.
- Préserver intégralement sa présentation, son logo, ses badges, leurs versions, couleurs, liens et leur ordre. Aucune synchronisation automatique des badges ou du README.
- Les évolutions techniques, procédures, commandes, versions et états d'avancement doivent être documentés dans les sources versionnées appropriées (docs/, ROADMAP.md, manifests), puis propagés au wiki par sa CI existante.
- Seule une demande explicite du propriétaire du dépôt visant précisément README.md autorise une modification, limitée au périmètre demandé. Une demande générale de documentation ou de développement ne constitue pas cette autorisation.
- Avant chaque commit, vérifier que le diff ne contient aucune modification de README.md non explicitement autorisée. Préserver toute modification déjà effectuée par l'utilisateur.

<!-- CorvusSoftware:END -->
