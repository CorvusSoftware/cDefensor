# cDefensor - Feuille de route de référence

Statut : M00 à M02, critères techniques validés ; M03 en cours. Les preuves et limites sont précisées par jalon. Les IDs sont stables ; une tâche ne doit traiter qu'une tranche du jalon autorisé. Les dépendances sont obligatoires. P0 = nécessaire à la première version exploitable ; P1 = important après le socle ; P2 = optionnel, sous réserve d'un usage démontré. Une option exclue n'est pas un oubli.

## 0. Périmètre fonctionnel (registre de référence)

Les règles locales sont déterministes ; la sanction est séparée de la détection. La colonne décision ne constitue pas un état d'implémentation.

| Domaine | Fonctionnalités | Décision |
|---|---|---|
| Raid | rafales d'arrivées, bots non autorisés, âge du compte, lockdown temporaire | P0 M05 |
| Nuke | suppression/création massive de salons/rôles, bannissements, expulsions, timeouts, débannissements massifs, octrois massifs de rôles | P0 M06 |
| Intégrité | permissions dangereuses, modifications serveur/vanité, webhooks, applications externes, emojis/stickers, règles AutoMod natives | P0 M06 ; uniquement événements et permissions effectivement accessibles |
| Contenu | flood, spam répété, mentions massives/everyone, spam de ping, invitations, phishing/scam, liens malveillants, pièces jointes selon métadonnées, caractères invisibles | P0 M04 |
| AutoMod | règles Discord natives, mots interdits configurables, exclusions, slowmode automatique | P0 M04/M06 |
| Réponse | incidents, suppressions ciblées, timeout, quarantaine, libération, lockdown, panic mode, sanctions proportionnées, appel/revue humaine | P0 M03/M05/M06 |
| Accès | permissions/hierarchie, membres/rôles de confiance, salons ignorés, liste de blocage locale si besoin, restriction du dashboard | P0 M02/M03 |
| Identité | vérification Discord à code unique, rôle d'accès, ancienneté configurable, revue staff, maintenance | P1 M08 |
| Récupération | snapshots de rôles/salons/overwrites, historique, validation, restauration additive, sauvegarde DB, copie externe S3 facultative | P0 M07 ; S3 P1 |
| Pilotage | configuration Discord, état, incidents, logs, setup guidé minimal, catalogue fr/en/de | P0 M09 |
| Audit | événements et résultats de sécurité, redaction et rétention ; pas d'archivage généralisé des messages | P0 M03/M09 |
| Signaux secondaires | ghost-ping, honeypot, usurpation, filtrage profils/liens adultes, limite de membres par rôle | P2 M12, étude individuelle ; pas de sanction sur signal faible |
| IA | classification sémantique facultative, décision humaine ou politique locale sûre | P2 M13 |
| Web | dashboard/API externe et vérification web | P2 M14 uniquement si besoin confirmé ; aucun pistage IP pour doubles comptes |
| Communauté | tickets, bienvenue/départ/boost, nettoyage hoisting, rotation présence, commandes owner par mention/à distance | Exclu |
| Marketing | Top.gg, statistiques publiques marketing | Exclu du produit de sécurité ; décision ultérieure indépendante |
| Double compte | rapprochement par IP, fingerprint ou surveillance intrusive | Exclu ; revue manuelle de signaux non intrusifs seulement |
| Autres | fonctionnalités non listées, microservices distribués, multi-instance, framework de plugins | Hors périmètre initial ; décision explicite nécessaire |

Ne pas faire croire qu'un bot peut prévenir une opération Discord avant qu'elle arrive : protections post-événement best-effort, limitations et permissions documentées. Pas de promesse de restauration exacte de ressources non accessibles ou de messages supprimés.

## M00 - Gouvernance et cadrage (P0)

Dépendances : aucune. Livrables : AGENTS.md, ROADMAP.md, docs/ARCHITECTURE.md, README, arborescence et mémoire minimale.
- [x] Règles d'ingénierie, périmètre, frontières, exclusions et critères écrits.
- [x] Vérifier arborescence Git et absence de code métier prématuré, secrets et contenu privé.
- [x] Valider les choix de cible auprès du mainteneur avant de modifier la stack.
Sortie : documents cohérents et commit vérifié ; aucune fonctionnalité prétendue active.

## M01 - Fondations, contrats et outils (P0)

Dépendances : M00. Propriétaires : Gateway/Guard/Recovery/Storage, Python uniquement quand M13 est autorisé pour le runtime.

Première tranche : contrat member_joined v1, fixture et tests de référence (3 tests locaux réussis), workflow de typographie et contrats. CI de référence verte après fusion. Deuxième tranche : prototype N-API Linux pour valider un événement synthétique depuis TypeScript dans Rust, sans logique métier. Premier build, lint Rust et 3 tests natifs réussis ; Cargo.lock versionné, CI verrouillée validée et fusionnée. Troisième tranche : contrats décision/intention/résultat pour un flux de quarantaine synthétique, identifiants de corrélation et révision de politique, sans exécution Discord. Contrôles relationnels et persistance à M03. Quatrième tranche : contrats member-policy, member-incident et role-snapshot v1, avec fixtures et tests de référence. Snapshot limité aux rôles. Cinquième tranche : prototype Recovery Go, validation sémantique et transport local TypeScript/Go, sans sauvegarde ou restauration. Premier build et 3 tests Go/TypeScript réussis en CI ; lockfile npm généré puis versionné. Quatrième test local de limites processus et reçu, rejet des séquences UTF-16 isolées ; cinquième tranche fusionnée. Sixième tranche : modèle de menace, invariants d'ordre/replay/idempotence et benchmark reproductible des frontières Rust/Go ; benchmark mesuré et fusionné (référence dans docs/FOUNDATIONS.md). Septième tranche : contrôles Gitleaks et OSV-Scanner épinglés, vérification des empreintes et exécution bloquante en CI ; PR #7 verte, Gitleaks sans fuite détectée et OSV sans avis détecté sur 3 packages npm, 106 Cargo, 7 Python et 1 Go extrait ; la bibliothèque standard Go était exclue par défaut de cet audit. Huitième tranche : durcissement des frontières (clés JSON ambiguës, erreurs de sérialisation, cohérence du reçu Recovery), tests de régression validés sur push et PR #8, fusion confirmée. Neuvième tranche : comparaison différentielle Recovery/schéma et contrôle explicite du rapport OSV pour stdlib Go ; tests différentiels réussis, audit stdlib activé et sept avis détectés sur Go 1.26.9 ; mise à jour corrective vers 1.26.12, CI push et PR #9 réussies (20 tests et audit des quatre écosystèmes, Go stdlib 1.26.12 explicitement couvert). Fusion confirmée. Revue indépendante et fuzzing approfondi restent des limites documentées avant mise en production.
- [x] Choisir versions supportées, toolchains épinglées, manifests/lockfiles pour les composants utilisés ; commandes minimales documentées dans docs/FOUNDATIONS.md et CI, pas de dépendance sans usage.
- [x] Définir schémas versionnés des événements, politiques, décisions, incidents, résultats, snapshots ; IDs décimaux textuels, timestamps UTC, limites de payload, codes d'erreur, versions et compatibilité (sept contrats du flux initial, extensions introduites avec leur usage).
- [x] Définir ordre par serveur, identifiants de corrélation/idempotence, révision de message/politique, annulation et règles de replay (contracts/README.md ; implémentation M02/M03/M04).
- [x] Tester sur une tranche réelle le binding Rust (N-API Linux), son cycle de vie, erreurs et coût ; interface Go JSON stdin/stdout bornée, preuves CI et benchmark. Ne créer Python qu'à M13.
- [x] Définir tests communs, fixtures synthétiques, lint/format/typecheck/build, pipeline CI en lecture seule et contrôles secrets/dépendances ; échecs bloquants, actions épinglées, aucune CI verte artificielle.
- [x] Intégrer à la CI le contrôle de l'absence du tiret cadratin (Unicode U+2014) dans tous les fichiers texte versionnés, conformément à AGENTS.md.
- [x] Documenter modèle de menace (acteur malveillant, compte compromis, bot compromis, panne, permissions, entrée non fiable, isolation, fournisseur externe), décisions et limites ; baseline de performance et critères chiffrés reproductibles avant optimisation (référence séquentielle synthétique, objectifs opérationnels ultérieurs).
Sortie : un seul flux synthétique traverse un vrai contrat TypeScript/Rust ; tests valides/invalides, Unicode, identifiants >2^53, compatibilité, erreurs et limites ; CI réelle verte. Aucun module métier anticipé.

## M02 - Gateway Discord et stockage (P0)

Dépendances : M01. Propriétaires : TypeScript/SQL.

Première tranche : stockage SQLite via node:sqlite, migration transactionnelle 001_guilds, requêtes paramétrées, IDs uint64 textuels, WAL, contrôle d'intégrité et commande locale check:storage. Quatre tests réussis sur Node 22.16.0/TypeScript 5.8.3 disponibles localement ; CI push/PR #10 verte et fusion confirmée. Deuxième tranche : validation du token par environnement et du répertoire, commande check:gateway sans connexion réseau, réservation SQLite séparée maintenue jusqu'à fermeture du stockage, avec reprise après SIGKILL. Quatre nouveaux tests locaux réussis sur Node 22.16.0/TypeScript 5.8.3 ; CI push/PR #11 verte et fusion confirmée. Troisième tranche : Discord.js 14.28.1, intent Guilds seul, un shard, connexion et état de santé, registre de serveurs, arrêt borné et réservation maintenue jusqu'à fermeture. Six tests simulés réussis en CI initiale, audit OSV sans avis signalé. Lockfile npm généré puis versionné ; test de nouvelle session et ordre login/destroy renforcés, CI verrouillée push/PR #12 verte et fusion confirmée. Quatrième tranche : intent GuildMembers nécessaire au flux member_joined, normalisation minimale, chargement du véritable addon Rust et file FIFO bornée (256, lots de 16), arrêt explicite en saturation/erreur. Tests d'intégration natifs réussis en CI push/PR #13, fusion confirmée. Cinquième tranche : consultation cdefensor-access, droits owner/admin/gestionnaire et hiérarchie depuis lectures REST fraîches dans le serveur courant ; réponse éphémère, concurrence limitée et annulation. Sept tests ciblés ajoutés, dont un test de la frontière InteractionCreate et de l'annulation en vol ; CI push/PR #14 verte (46 tests), fusion confirmée. Sixième tranche : migration 002_guild_exemptions, clé composite serveur/type/ID, plafond 256 par serveur, consultation/ajout/retrait par le propriétaire seul, vérification REST des ajouts et du propriétaire, refus de @everyone. Six nouveaux tests réussis en CI push/PR #15 (52 tests), fusion confirmée. Septième tranche : migration 003_member_policies, configuration désactivée par défaut, lecture et modification propriétaire seul, compare-and-swap sur révision et bornes du contrat. Seuls disabled et observe sont configurables ; quarantine reste interdit jusqu'à sa tranche métier. Six nouveaux tests réussis en CI push/PR #16 (58 tests), fusion confirmée. Aucune inscription de commande ni action réelle ; exemptions non consommées par les protections avant M03/M04. M02 clôturé pour le socle technique ; revue indépendante et tests réels restent hors des preuves disponibles.
- [x] Connexion, intents strictement nécessaires, lifecycle, gestion des événements/partials, reconnexion, backpressure, shutdown propre ; aucun token dans les workers (PR #12 à #13, flux initial member_joined simulé).
- [x] Configuration validée au démarrage, secrets par environnement, mode test isolé, statut santé/dégradation, prévention du lancement concurrent (preuves PR #10 à #13, verrou sur un volume commun).
- [x] SQLite WAL selon besoin, FK, migrations versionnées transactionnelles, contrôle d'intégrité, accès paramétré ; persistance sur /data ou chemin configuré (preuve PR #10).
- [x] Schéma minimal extensible par migrations réelles : serveurs, politiques et accès (PR #10, #15, #16) ; incidents/actions, quarantaines, lockdowns, vérification, snapshots et audit introduits uniquement avec leur usage aux jalons suivants.
- [x] Autorisation serveur pour commandes actuelles, séparation owner/administrateur/gestionnaire, hiérarchie, refus inter-serveur, membres/rôles de confiance et exemptions de salons (PR #14 à #15 ; futures mutations et API à revalider lors de leur introduction).
- [x] Cache métier non introduit faute de besoin : lectures SQLite et REST fraîches, file applicative bornée. Les caches internes Discord.js ne constituent pas une autorité de sanction ; bornage de leur coût à approfondir sur charge représentative.
Sortie : démarrage/arrêt/reconnexion simulés, migrations neuves et réexécutées, isolation multi-serveur, permissions/ID invalides, échec DB et reprise ; aucun test sur serveur réel sans autorisation.

## M03 - Incidents, sanctions et audit (P0)

Dépendances : M02. Propriétaires : Rust pour propositions ; Gateway/SQL pour exécution et état.

Première tranche : journal d'arrivées validées en mode observe, migration 004_member_events, identité durable par serveur/membre/instant d'arrivée, révision de politique conservée, rétention logique 24 h et plafonds 10 000 par serveur/100 000 au total. Purge au démarrage et toutes les 60 s pendant l'exécution ; absence de replay ou de décision. Sept nouveaux tests réussis en CI push/PR #17 (65 tests), fusion confirmée. Deuxième tranche : migration 005_member_observations, première proposition Rust de revue au franchissement de seuil des membres distincts observés (fenêtre courante, serveur et révision), décision/incident liés à l'événement et persistés atomiquement. Sept nouveaux tests réussis en CI push/PR #18 (72 tests), fusion confirmée ; aucun effet Discord, aucune attribution de raid certaine. Troisième tranche : migration 006_incident_reviews et commande propriétaire cdefensor-incidents (liste, préparation, confirmation, annulation). Une intention locale par incident, UUID stable, pending/succeeded/cancelled, rétention en cascade et confirmation explicite ; cinq tests réussis en CI verrouillée push/PR #19 (77 tests), fusion confirmée. Quatrième tranche : lecture audit BOT_ADD sur incident source bot, propriétaire vérifié avant et après lecture, un seul appel borné (100 entrées, fenêtre ±30 s, délai 60 s), attribution ambiguë ou action propre sans acteur exposé, aucune persistance de données d'audit. Cinq nouveaux tests réussis en CI push/PR #20 (82 tests), fusion confirmée. Cinquième tranche : diagnostic timeout dans cdefensor-access réservé au propriétaire, permissions ModerateMembers, hiérarchie, cible administrateur et exemptions membre/rôle relues ; aucun effet Discord, quatre tests réussis en CI push/PR #21 (86 tests), fusion confirmée. Sixième tranche : timeout manuel unique de 60 s, désactivé sauf serveur explicitement configuré, incident acquitté et infraction indépendante confirmée par propriétaire, état antérieur, révision, exemptions et adhésion revalidés. Migration 007, intention pending et résultat unknown avant PATCH unique, états succeeded/failed/reconciled, réconciliation sans mutation. Six tests réussis en CI push/PR #22 (92 tests), fusion confirmée. Septième tranche : liste paginée des intentions non résolues, y compris sans incident source ni activation, et état précédent/demandé dans le statut propriétaire. Cinq nouveaux tests : récupération d'UUID, isolation/pagination, SIGKILL avant/après effet simulé et conservation d'une modification admin concurrente. Cinq tests réussis en CI push/PR #23 (97 tests), fusion confirmée. Huitième tranche : aperçu propriétaire de restriction individuelle SendMessages dans un seul salon textuel, bitfields uint64 exacts, état allow/deny/absent et distinction règle absente/vide, plan de restauration et détection de changement entre lectures. Cinq tests réussis en CI push/PR #24 (102 tests), fusion confirmée. Neuvième tranche : migration 008, plans locaux de restriction explicites et bornés, conservation précise des deux états, contrôle propriétaire et exemptions avant enregistrement, comparaison en lecture seule et suppression locale. Cinq tests réussis en CI push/PR #25 (107 tests), fusion confirmée. Dixième tranche : diagnostic de permissions de salon ViewChannel/SendMessages/ManageRoles, ordre everyone/rôles/membre, contournement Administrator au niveau serveur, contrôle conservateur des masques soumis/restaurés et refus d'enregistrer un plan sans réduction effective des bits d'envoi. Cinq tests réussis en CI push/PR #26 (112 tests), fusion confirmée. Onzième tranche : migration 009 et restriction manuelle SendMessages d'un seul salon textuel sans catégorie, serveur explicitement activé, confirmation propriétaire après vérification indépendante, plan lié à l'adhésion et à la révision observe, journal inconnu avant PUT/DELETE et libération conditionnée à une application confirmée. Réconciliation en lecture seule et refus de restauration en cas de divergence. Neuf tests réussis en CI push/PR #27 (121 tests), fusion confirmée. Douzième tranche : seconde lecture des rôles et de l'adhésion avant mutation, exemption salon pour restriction (pas pour libération corrective), audit propriétaire des acteurs/instants, quatre SIGKILL avant/après application/libération simulée et trois tests de concurrence/exemptions/audit. Sept tests réussis en CI push/PR #28 (128 tests), fusion confirmée. Treizième tranche : cdefensor-audit, projection des derniers états des trois journaux locaux avec pagination de cinq lignes, rétention existante, absence de cible/contenu brut, vérification propriétaire avant/après et cadence globale d'une consultation par seconde. Six tests réussis en CI push/PR #29 (134 tests), fusion confirmée. Quatorzième tranche : migration 010, gravité indicative Rust du signal de seuil (moderate/elevated), preuves originales conservées, anciennes lignes unclassified, priorité propriétaire des revues ouvertes puis gravité et récence. Quatre tests réussis en CI push/PR #30 (138 tests), fusion confirmée ; aucune autorisation de sanction issue du classement. Quinzième tranche : corrélation de lecture par serveur, révision, motif et tranche UTC fixe de max(300 s, fenêtre de détection), compteur d'observations retenues et pagination de cinq incidents par curseur de priorité. Identités et revues individuelles conservées, aucune attribution commune ni sanction. Quatre tests réussis en CI push/PR #31 (142 tests), fusion confirmée. Seizième tranche : migration 011, observation factuelle BOT_ARRIVAL_OBSERVED même hors franchissement du seuil dans la fenêtre active observe ; un incident par événement, priorité au franchissement, aucun constat de bot non autorisé. Audit BOT_ADD accessible sur les arrivées isolées, contexte relu avant divulgation. Quatre tests réussis en CI push/PR #32 (146 tests), fusion confirmée. Dix-septième tranche : migration 012, liste locale des bots préautorisés désactivée par défaut, 32 IDs par serveur, révision commune avec la politique membre, commande propriétaire et résultat listed/unlisted historique sur les observations de bots. Quatre tests réussis en CI push/PR #33 (150 tests), fusion confirmée. Dix-huitième tranche : migration 013, observation bornée des changements de bitfields de rôles en mode observe et audit ROLE_UPDATE sur cible et masques exacts, fenêtre fermée, répétition/ambiguïté sans attribution, lecture privée propriétaire. Cinq tests réussis en CI push/PR #34 (155 tests), fusion confirmée. Dix-neuvième tranche : migration 014 et observation des ajouts/retraits individuels de rôle à adhésion identique, lecture bornée MEMBER_ROLE_UPDATE sur cible/rôle/direction exacts. Cinq tests réussis en CI push/PR #35 (160 tests), fusion confirmée. Vingtième tranche : migration 015, classement Rust des nouveaux bits sensibles d'un rôle (critical/elevated/other), preuve historique conservée, file propriétaire prioritaire paginée. Quatre nouveaux tests réussis localement. Vingt et unième tranche : migration 016, classement des attributions individuelles de rôles sur masque en cache, sans inference de droits effectifs ; tests de migration, persistance, affichage et flux natif réussis localement. Quarantaine globale et sanctions automatiques restent désactivées. Les bornes sont conservatrices et le coût de charge doit être mesuré avant les protections M05.

Tranche corrective M03 après la migration 016. Le Gateway compare les identifiants de rôles avant filtrage du cache. Les deux journaux de rôles refusent l’attribution pendant la dernière minute de rétention. Pour BOT_ADD, ROLE_UPDATE et MEMBER_ROLE_UPDATE, une page pleine doit être strictement décroissante et dépasser la borne basse de la fenêtre. Quatre nouveaux tests de régression. Compilation TypeScript et 170 tests locaux réussis (158 Node.js, 12 Python), avec SQLite temporaire et Discord simulé. Revue indépendante effectuée. PR #39 fusionnée, contrôles GitHub réussis. Aucun test Discord réel.

Deuxième tranche corrective M03. Le timeout manuel exige un acquittement du propriétaire actuel à la préparation et à la confirmation. Les lectures des timeouts et restrictions respectent les échéances avant purge et préservent les actions à récupérer. Cinq tests de régression ajoutés. Compilation TypeScript et 175 tests locaux réussis (163 Node.js et 12 Python) avec SQLite temporaire et Discord simulé. Revue indépendante effectuée. PR #40 fusionnée.

Troisième tranche corrective M03. Les journaux de membres et de rôles récupèrent la place des lignes expirées avant de refuser une insertion. La migration 017 assure la reprise des arrivées en avance, exclues des compteurs jusqu’à leur évaluation. Neuf tests ajoutés, dont une reprise après redémarrage et un lot de 161 arrivées sous horloge simulée. Revue indépendante et correction du délai entre lots pleins. Compilation TypeScript et 184 tests locaux réussis (172 Node.js, 12 Python). CI push et PR #41 réussies, fusion confirmée. Mesures en charge réelle à confirmer.

M03 - Priorité des attributions individuelles. La commande propriétaire cdefensor-role-audit accepte priority-member sans ID. Elle présente cinq ajouts sensibles par page dans le serveur courant, avec classement historique, rétention de 24 h et contrôle du propriétaire avant et après lecture. Aucune migration ni sanction. Trois tests ajoutés. Compilation TypeScript, 187 tests locaux (175 Node.js et 12 Python), rendu du wiki et revue indépendante réussis. CI push et PR #42 réussies, fusion confirmée.

M03 - Contexte des attributions individuelles. Avec context-member et l'UUID d'un ajout, le propriétaire peut examiner les cinq changements sensibles les plus proches du même rôle, à révision identique, dans les 60 s avant ou après réception. Guard vérifie la cohérence du masque en cache. Lecture privée sans inférence de causalité, migration ni sanction. Quatre tests ajoutés et test du verrou SQLite stabilisé. Compilation TypeScript et Rust, 191 tests locaux (179 Node.js et 12 Python) et revue indépendante du rapprochement réussis. PR #43 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Arrivée de bot et attribution sensible. Pour un ajout critical ou elevated, context-member indique au propriétaire l’UUID de l’incident associé à la même arrivée de bot. Le serveur, le membre, l’heure exacte d’arrivée et la révision doivent correspondre. Les deux observations restent soumises à leur rétention de 24 h. Aucun nouvel enregistrement ni sanction. Compilation TypeScript, 192 tests locaux (180 Node.js et 12 Python) et revue indépendante réussis. PR #44 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Limitation des consultations d’audit. Le Gateway applique aussi à l’audit BOT_ADD de cdefensor-incidents le délai global de 1 000 ms entre démarrages de commandes d’audit. La liste des incidents ne consomme pas ce délai. Test de régression à 999 et 1 000 ms avec Discord simulé, compilation TypeScript, 193 tests locaux (181 Node.js et 12 Python) et revue indépendante réussis. PR #45 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Réduction des traces après purge SQLite. Le Gateway exige secure_delete activé et journal_size_limit à zéro avant les migrations. Trois tests couvrent les pages après checkpoint, la réutilisation du WAL après libération d’un lecteur et le refus de démarrer si SQLite ne confirme pas les réglages. Durées de rétention inchangées. Compilation TypeScript, 196 tests locaux (184 Node.js et 12 Python) et revue indépendante réussis. PR #46 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Purge périodique des arrivées par lots de 256. Le Gateway traite les autres événements entre deux lots et conserve le seuil d’expiration du début du passage. La purge au démarrage reste intégrale. Mesure comparative locale sur 100 000 arrivées synthétiques dans docs/INCIDENTS.md. Compilation TypeScript, 199 tests locaux (187 Node.js et 12 Python) et revue indépendante réussis. PR #47 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Reprise sur saturation du journal des arrivées. Une insertion bloquée peut supprimer un seul lot de 256 arrivées expirées au maximum avant un nouvel essai. Si le serveur est plein, le lot est limité à ce serveur, même en cas de saturation globale. Les tests couvrent les deux plafonds séparément et ensemble, la conservation des arrivées valides et l’annulation de la transaction sur erreur du Guard. Mesure locale dans docs/INCIDENTS.md. Compilation TypeScript, 201 tests locaux (189 Node.js et 12 Python) et revue indépendante réussis. PR #48 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Revue des résultats inconnus. Le filtre facultatif unknown de cdefensor-audit regroupe les timeouts et restrictions de salon dont le résultat reste inconnu. Lecture privée propriétaire, cinq actions par page et curseurs distincts de l’historique complet. Aucune réexécution ni modification de rétention. Compilation TypeScript, 203 tests locaux (191 Node.js et 12 Python) et revue indépendante réussis. PR #49 fusionnée, contrôles Wiki et Foundation checks réussis. Enregistrement Discord à confirmer.

M03 - Comparaison des restrictions ouvertes. L’opération compare de cdefensor-quarantine permet au propriétaire de distinguer la règle initiale, la proposition et un conflit après relecture de Discord. Aucune transition locale ni écriture de permission. Trois tests ajoutés. Compilation TypeScript, 206 tests locaux (194 Node.js et 12 Python) et revue indépendante réussis. PR #50 fusionnée, contrôles Wiki et Foundation checks réussis. Enregistrement Discord à confirmer.

M03 - Comparaison des timeouts incertains. L’opération compare de cdefensor-timeout permet au propriétaire de comparer deux lectures Discord stables aux échéances initiale et demandée sans modifier le statut unknown ni rejouer le timeout. Validation des dates calendaires renforcée pour les timeouts. Quatre tests ajoutés. Compilation TypeScript, 210 tests locaux (198 Node.js et 12 Python) et revue indépendante réussis. PR #51 fusionnée, contrôles Wiki et Foundation checks réussis. Enregistrement Discord à confirmer.

M03 - Vérification de l’adhésion pour les restrictions de salon. Les timeouts et restrictions partagent la validation des dates Discord. Les opérations save et check relisent le contexte du membre et du bot. Un plan lié à une adhésion ne peut plus être présenté comme inchangé après une nouvelle arrivée du membre ou un déplacement sous une catégorie. Deux tests de régression ajoutés. Compilation TypeScript, 212 tests locaux (200 Node.js et 12 Python) et revue indépendante réussis. PR #52 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Autorisation fraîche des timeouts manuels. À la préparation et à la confirmation, le Gateway vérifie deux fois la hiérarchie, les rôles et les permissions du membre et du bot. Il contrôle encore les exemptions après la dernière lecture du membre. Trois tests ajoutés. Compilation TypeScript, 215 tests locaux (203 Node.js et 12 Python) et revue indépendante réussis. PR #53 fusionnée, contrôles Wiki et Foundation checks réussis.

M03 - Réconciliation des timeouts manuels. Deux lectures concordantes sont nécessaires. Pour conclure UNCONFIRMED, elles doivent commencer au moins 60 secondes après l’échéance demandée. Seul le code Discord 10007 répété sur deux réponses HTTP 404 confirme une absence. Trois tests ajoutés. Compilation TypeScript, 218 tests locaux (206 Node.js et 12 Python) et revue indépendante réussis. CI distante à confirmer.

- [ ] Pipeline normalisation → détection → corrélation → politique → autorisation fraîche → intention persistée → action → résultat → réconciliation.
- [ ] Typologie et gravité explicables, preuves minimisées, politique de priorité, une action logique par incident, état pending/succeeded/failed/unknown/reconciled, limites des retries.
- [ ] Attribution d'audit bornée par acteur/cible/action et fenêtre ; ambiguïté = pas de sanction acteur. Ignorer les actions propres, dédupliquer événements, traiter ordre variable.
- [ ] Exécution ciblée : suppression, avertissement/log, timeout, kick/ban uniquement selon politique explicite proportionnée et vérifiée ; jamais de sanction de masse automatique.
- [ ] Quarantaine, permissions précédentes, libération/retry et conflits admin ; contrôle whitelist (exemption de sanctions, pas de corrections). Audit de résultat réel et revue humaine.
- [ ] Rétention/purge, redaction, accès aux logs, limites de débit et confidentialité ; traitement des actions manuelles.
Sortie : tests d'autorisation, doublons, race, échec Discord, crash après intention/après effet, reprise, absence d'attribution, corrections trusted, actions du bot, données sensibles non loguées.

Revue de clôture : M03 reste ouvert. Le chemin manuel timeout et la restriction d'un salon sont couverts par tests simulés, mais la gravité/priorité couvre les signaux d'arrivée de membres, les observations factuelles de bots, les ajouts directs de bits sensibles aux rôles et les attributions individuelles classées selon le masque en cache. La corrélation couvre le regroupement temporel des incidents, le rapprochement des deux journaux de rôles et le lien entre une attribution sensible et l’incident d’arrivée du bot. La corrélation générale entre détecteurs reste ouverte. L'audit d'attribution couvre BOT_ADD, ROLE_UPDATE et MEMBER_ROLE_UPDATE sur changements individuels observés, les autres actions ciblées (suppression, avertissement, kick/ban) et la quarantaine globale ne sont pas implémentées. SQLite réduit les traces après purge, sans délai garanti pour la réinitialisation du WAL. Les résultats inconnus restent conservés sans échéance automatique. La purge des sauvegardes, l’effacement sur le support physique, les limites de charge et la validation réelle autorisée restent à traiter. Ne pas cocher les critères globaux sur la seule base de la CI.

## M04 - Content Guard / AutoMod (P0)

Dépendances : M03. Propriétaires : Rust/Gateway.
- [ ] Détection flood et répétitions, fenêtres bornées par serveur/auteur/salon, mentions massives/everyone/ping ; slowmode configurable avec restauration.
- [ ] URL normalisées et analysées localement, invitations, phishing/scam, domaines bloqués et autorisés, obfuscation/Unicode, liens malveillants sans fetch arbitraire.
- [ ] Pièces jointes : règles de métadonnées, extensions, limites ; ne pas télécharger/exécuter les fichiers par défaut. Mots interdits configurables, limites et exceptions.
- [ ] AutoMod natif Discord : synchronisation idempotente et gestion des limites/permissions, respect des règles administrateur légitimes.
- [ ] Messages créés/modifiés/supprimés ; invalider les résultats obsolètes, ne pas compter deux fois une édition, éviter les doublons AutoMod/bot, ignorer bots/webhooks selon politique dédiée.
Sortie : fixtures positives/négatives, faux positifs légitimes, variantes Unicode/URL et entrées volumineuses, règles concurrentes, seuils et révision, dégradation sans IA, benchmark local.

## M05 - Raid Guard et protection d'urgence (P0)

Dépendances : M03. Propriétaires : Rust/Gateway/SQL.
- [ ] Fenêtres d'arrivées, signaux âge de compte/bot, réglages par serveur et seuils ; aucune sanction automatique sur âge seul sans politique explicite.
- [ ] Corrélation de rafales et signaux, risque, expiration, cooldown, escalade proportionnée, protection contre répétition.
- [ ] Lockdown/panic mode : activation manuelle autorisée et automatique selon politique, plan de ressources, capture allow/deny/absent avant action, durée et libération durable.
- [ ] Restaurer sans écraser un changement admin ultérieur ; gestion de conflit, état partiel, permissions manquantes et reprise après redémarrage.
Sortie : simulation normale/raid, isolation, concurrence, erreurs, redémarrage pendant lock/unlock, expiration et récupération. Pas de verrouillage irréversible ou sanction de masse.

## M06 - Nuke Guard et intégrité serveur (P0)

Dépendances : M03, M05 ; restauration dépend de M07, peut être livrée après lui sans déclarer M06 complet avant intégration.
- [ ] Corréler actions massives sur salons/rôles (création/suppression), membres (ban/kick/timeout/unban), octrois de rôles ; identifier acteur seulement avec preuve suffisante.
- [ ] Détecter escalade de permissions et changements destructeurs, appliquer rollback ciblé vérifié ; protéger paramètres serveur, vanité, emojis/stickers, webhooks, applications et AutoMod selon capacités Discord.
- [ ] Traiter webhooks abusifs et bots non autorisés sans supposer que tous sont malveillants ; éviter boucle d'auto-correction.
- [ ] Quarantaine de l'acteur attribué selon politique, déclenchement d'urgence, plan de restauration de ressources manquantes ; pas de mutation incontrôlée ni de recréation de ressources illégitimes.
Sortie : fixtures audit ambigu/retardé, multi-actions, hiérarchie, corrections partielles, actions propres, changements admin légitimes, restauration intégrée et limites Discord documentées.

## M07 - Recovery et sauvegardes (P0 ; S3 P1)

Dépendances : M02/M03. Propriétaires : Go pour archives/plans ; Gateway pour capture/restauration Discord et DB cohérente.
- [ ] Snapshot versionné des ressources restaurables, permissions/positions/relations, identifiants et checksum ; capture cohérente, debounce, file d'écriture bornée et exclusion des ressources non gérables.
- [ ] Écriture temporaire + publication atomique, historique, rétention, validation de schéma/tailles/chemins, import/export sans fuite, contrôle de tenant.
- [ ] Plan de restauration additive : prévisualisation, remappage des IDs, dépendances/overwrites, permissions, confirmation propriétaire liée au plan, expiration ; pas de suppression automatique.
- [ ] Reprise, idempotence, résultats partiels et réconciliation ; ne jamais recréer deux fois une ressource déjà restaurée.
- [ ] Sauvegarde SQLite cohérente via API supportée, test d'ouverture/intégrité et restauration hors production ; RPO/RTO documentés et mesurés.
- [ ] P1 : transfert S3 compatible TLS, identifiants de stockage limités, timeout/retry, intégrité après upload, échec externe n'efface jamais copie locale.
Sortie : archives valides/corrompues/malveillantes, crash et disque plein, restore dry-run et reprise, DB WAL active, validation du backup restauré ; S3 uniquement si activé.

## M08 - Identity Guard (P1)

Dépendances : M02/M03.
- [ ] Vérification via Discord, défi aléatoire à usage unique et expiration, limitation de tentatives, consommation atomique, isolation serveur/membre.
- [ ] Attribution/retrait de rôle selon hiérarchie, récupération après erreur Discord, configuration et revue staff avec contrôle d'accès.
- [ ] Signaux non intrusifs, âge minimal configurable et revue humaine ; aucune collecte IP/fingerprint, aucune assimilation automatique à un double compte.
- [ ] Rétention explicite, purge des workflows et données ; minimisation, suppression/export autorisés si nécessaire.
Sortie : replay, expiration, concurrence, tentative inter-serveur, reprise, rôle inaccessible et purge testés. L'échec de vérification ne déclenche pas automatiquement un ban.

## M09 - Dashboard Discord, audit et i18n (P0)

Dépendances : M02/M03 ; panneaux activés au fur et à mesure des capacités M04–M08.
- [ ] /config, /status, /help ; commandes incident/urgence/quarantaine/backup uniquement si elles apportent un accès opérationnel réel.
- [ ] Panneaux groupés par famille, états actif/désactivé/dégradé/non disponible, valeurs et erreurs lisibles, setup minimal et contrôle des permissions.
- [ ] Autorisation à chaque interaction, liaison à l'utilisateur/serveur, expiration, confirmation sensible, protection contre double clic/rejeu ; limites Discord.
- [ ] Journaux structurés de sécurité, filtrage et accès ; pas de logs de contenu généralisés. Indicateurs de santé et alertes opérationnelles utiles.
- [ ] Catalogues fr/en/de à clés stables, interpolation sûre, pluriels, fallback, parité ; aucun texte métier dupliqué dans les moteurs.
Sortie : tests des parcours et accès, changements de config persistés, actions sensibles, catalogue complet, composants valides, logs non trompeurs.

## M10 - Compatibilité, migration et validation système (P0)

Dépendances : M04–M07, M09 ; M08 si activé.
- [ ] Établir matrice de comportement cible versus référence autorisée ; cas à conserver, fusionner, supprimer, dégrader explicitement. Pas de copie du dépôt privé dans ce dépôt public.
- [ ] Si migration demandée et autorisée : inventaire de schéma/données, mapping config/whitelist/états lockdown/quarantaine/snapshots, migration à sec sur copie anonymisée, contrôle compteurs et intégrité, rapport des champs abandonnés et rollback. Aucun transfert de données réelles non autorisé.
- [ ] Tests unitaires, contrats cross-langages, intégration Discord simulée, replay synthétique, fuzzing ciblé parsing/archives/FFI, concurrence et crash-recovery ; tests négatifs permissions et isolation.
- [ ] Mesurer latences p50/p95/p99, mémoire et débit selon baseline M01, limites et temps de récupération ; aucune promesse de gain non mesuré.
- [ ] Review indépendante sur auth, actions, stockage, FFI, archives et secrets ; résoudre findings critiques/hauts.
Sortie : matrice P0 entièrement prouvée, risques résiduels explicites, Quality Gate PASS avant candidature release.

## M11 - Déploiement et exploitation (P0)

Dépendances : M10.
- [ ] Docker reproductible multi-stage, image minimale non-root, toolchains et dépendances verrouillées, composants optionnels absents si inutilisés.
- [ ] Railway ou équivalent : une instance, volume persistant, secrets, health/readiness selon plateforme, arrêt ordonné, migration contrôlée ; pas de double consommateur Discord.
- [ ] CI complète build/lint/test/contrats/migrations/image/audit, SBOM et vérification de supply chain proportionnée ; branch protection à configurer avec autorisation.
- [ ] Runbooks démarrage, panne Discord/DB/worker, incident critique, récupération/restauration, sauvegarde, rotation secrets, mise à niveau et rollback ; procédure de vulnérabilité.
- [ ] Staging autorisé avec bot/serveur de test, validation des intents/permissions/rate limits et arrêt/redémarrage ; aucune production avant accord explicite.
- [ ] Release versionnée, changelog, documentation utilisateur minimale, preuve de restore et compatibilité.
Sortie : répétition staging et rollback prouvés, aucune régression critique/haute, P0 PASS. Déploiement effectif soumis à autorisation.

## M12 - Signaux secondaires (P2, décision par fonctionnalité)

Dépendances : M10. Évaluer séparément ghost-ping, honeypot, usurpation, profils/liens adultes et plafond de rôle : usage réel, faux positifs, confidentialité, coût et limites Discord. Un module refusé reste exclu, pas de stub. Ne créer une règle qu'avec décision documentée, test négatif et intégration au moteur existant.
Sortie : décision conserver/rejeter pour chaque fonction ; si retenue, critères et régression prouvés.

## M13 - Intelligence Python facultative (P2)

Dépendances : M04/M10, usage démontré et accord explicite.
- [ ] Comparer utilité aux règles locales sur corpus synthétique/autorisé ; métriques précision/rappel, faux positifs et coût. Choisir fournisseur/modèle seulement après évaluation et revue confidentialité.
- [ ] Worker local à contrat versionné, entrée minimisée, validation stricte du résultat, timeout, quotas, circuit breaker et annulation ; pas de réseau quand désactivé.
- [ ] Classification tardive et facultative ; aucune mutation Discord, aucun secret Discord, aucune sanction irréversible sur résultat seul, révision message/politique revalidée.
- [ ] Tests provider mocké, erreurs, délais, sortie invalide, prompt injection, panne et confidentialité ; aucun contenu réel envoyé sans autorisation.
Sortie : amélioration démontrée et coût accepté, protections locales autonomes, opt-in. Sinon ne pas déployer le worker ; cinq langages restent la cible et non un quota artificiel de code.

## M14 - Interfaces externes (P2)

Dépendances : M08/M09/M10, besoin et autorisation explicites.
- [ ] Décider séparément dashboard/API externe et vérification web ; ne pas ajouter de service pour dupliquer /config.
- [ ] Si accepté : authentification/autorisation par serveur et action, assertion versionnée courte liée à requête et nonce à usage unique, replay refusé, TLS, CSRF/CORS adaptés, quotas, journal redigé, révocation/expiration.
- [ ] Vérification web facultative sans collecte IP/fingerprint, fallback Discord toujours fonctionnel, aucun droit supplémentaire implicite.
- [ ] Tests de rejeu, cross-tenant, permissions, saturation, indisponibilité, expiration et confidentialité.
Sortie : revue sécurité et tests d'intégration ; sinon fermeture documentée du jalon sans implémentation.

## M15 - Maintenance continue (après release)

- [ ] Suivi de la compatibilité Discord, des dépendances et vulnérabilités ; mises à jour ciblées avec preuve de régression.
- [ ] Exercices réguliers de restauration et revue des incidents/faux positifs, rétention, performance et coût ; ajustements de seuils mesurés.
- [ ] Suppression du code mort et des options inutilisées ; aucune expansion de fonctionnalités sans besoin documenté.
- [ ] Évaluer scaling uniquement sur métriques ; état partagé atomique, partitionnement/ordre par serveur et reprise doivent être prouvés avant toute seconde instance.

## Suivi et règle de clôture

Pour chaque tranche : ID de jalon, périmètre exact, critères, preuves, diff, risques, statut PASS/PARTIAL/BLOCKED. Ne cocher une case que sur preuve réelle. Un jalon P2 non retenu est marqué rejeté avec raison, pas implémenté. M06/M07 peuvent avancer par tranches indépendantes mais la restauration intégrée est obligatoire pour la release. Les commandes et versions ne deviennent officielles qu'après leur création et validation. Toute modification de périmètre ou architecture est une décision explicite, pas une initiative silencieuse de Codex.
