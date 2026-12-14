# cDefensor

Projet CorvusSoftware : bot de sécurité défensive pour Discord. Réécriture orientée protection, audit et récupération ; aucun code applicatif disponible à ce stade.

- [AGENTS.md](AGENTS.md) : règles obligatoires pour les agents de développement.
- [ROADMAP.md](ROADMAP.md) : périmètre, jalons, critères d'acceptation et exclusions.
- [Architecture](docs/ARCHITECTURE.md) : frontières TypeScript, Rust, Go, Python et SQL.

Les dossiers réservés sont matérialisés par des .gitkeep. Aucun service Discord n'est opérationnel ; aucun déploiement n'est défini. M01 : premier contrat JSON Schema et contrôle de typographie ; Python 3.13.5 sert uniquement aux tests de contrat, pas au runtime. Les composants sont ajoutés par tranches validées, sans code de remplissage. Python est une option fonctionnelle, pas une dépendance obligatoire en production.

## Tests de contrat

Dans un environnement virtuel Python 3.13.5 :

```sh
python -m pip install --no-deps -r tests/contracts/requirements.txt
python -m unittest discover -s tests/contracts -v
```

## Prototype de frontière TypeScript/Rust (M01)

Sous Linux, avec Node selon .nvmrc et Rust selon rust-toolchain.toml, le contrat canonique est compilé et validé par le Guard natif (N-API). Le prototype ne possède ni état, ni accès réseau, ni pouvoir de sanction. Python sert toujours aux tests de référence uniquement.

```sh
npm ci --prefix apps/gateway --ignore-scripts
npm run build --prefix apps/gateway
cd engines/guard
cargo build --locked --release
cp target/release/libcdefensor_guard.so target/release/cdefensor_guard.node
cd ../..
node --test tests/integration/guard.test.mjs
```

## Prototype Recovery Go (M01)

Le module Go valide un snapshot de rôles sur stdin et retourne un reçu JSON (version, serveur, nombre de rôles, SHA-256 des octets transmis). Le Gateway vérifie ce reçu et lance uniquement un exécutable local de confiance, sans shell ni environnement hérité. Limites : 512 Kio en entrée, 4 Kio par flux de sortie et 5 secondes par processus. Aucun archivage ni restauration Discord à ce stade.

Sous Linux avec Go selon tools/recovery/go.mod et le Gateway compilé :

```sh
cd tools/recovery
go vet ./...
mkdir -p dist
go build -mod=readonly -trimpath -o dist/recovery ./cmd/recovery
cd ../..
node --test tests/integration/recovery.test.mjs
```

## Benchmark des frontières (M01)

Après les builds Rust, Go et TypeScript ci-dessus :

```sh
node tests/benchmarks/boundaries.mjs
```

Mesure séquentielle synthétique : premier appel Guard (addon déjà chargé), 1000 échauffements et 10000 mesures Guard ; 3 échauffements et 50 mesures Go pour 2 puis 250 rôles, démarrage du processus inclus. La sortie JSON rapporte p50/p95/p99/max en millisecondes, taille des payloads et environnement. Le RSS est celui du Gateway uniquement, pas du processus Go. Les assertions bloquent une sortie incorrecte. Les temps ne sont pas des garanties de capacité ni un test concurrent ; aucun seuil de latence CI avant mesure de référence et définition des objectifs sur un environnement représentatif. Le timeout Recovery de 5 secondes reste une limite fonctionnelle testée.

Première référence mesurée le 14 décembre 2026 sur la [CI de la PR #6](https://github.com/CorvusSoftware/cDefensor/actions/runs/49246742313), Ubuntu 24.04 x64, noyau 7.0.0-1020-azure, AMD EPYC 7763, 4 CPU logiques, Node v24.20.0 :

| Scénario | Octets | Mesures | p50 ms | p95 ms | p99 ms | Max ms |
|---|---:|---:|---:|---:|---:|---:|
| Guard | 212 | 10000 | 0.003998 | 0.006061 | 0.009157 | 0.361258 |
| Recovery, 2 rôles | 376 | 50 | 2.586115 | 2.991824 | 3.149917 | 3.149917 |
| Recovery, 250 rôles | 30774 | 50 | 5.592513 | 6.239882 | 6.481552 | 6.481552 |

Premier appel Guard : 1.792483 ms ; RSS Gateway : 74330112 octets (70.89 Mio). Une seule exécution séquentielle synthétique : p99 Go sur 50 échantillons correspond au maximum. Comparer les futures mesures dans les mêmes conditions avant toute conclusion de régression ou optimisation. Les objectifs de capacité concurrente et de déploiement restent à établir.

## Contrôles de sécurité CI

Gitleaks (arbre de travail) et OSV-Scanner (manifests verrouillés) sont exécutés avec des binaires épinglés et vérifiés par empreinte. Les résultats d'audit restent sensibles à la date des avis publiés ; une CI verte ne signifie pas absence de vulnérabilité. Voir [modèle de menace](docs/THREAT_MODEL.md) pour les limites.

Après compilation de Recovery, la comparaison différentielle avec le schéma canonique s'exécute avec les dépendances Python de test déjà installées :

```sh
PYTHONPATH=tests/contracts python tests/integration/recovery_parity.py
```

La CI vérifie aussi que le rapport OSV contient les quatre écosystèmes et la bibliothèque standard Go dans la version effectivement utilisée. Les tests de parité sont ciblés et ne remplacent pas le fuzzing.

## Stockage SQLite (M02)

Node fournit le module node:sqlite, sans ORM ni nouvelle dépendance. Le Gateway seul ouvre le stockage métier. La première migration contient uniquement les identifiants de serveurs, en texte décimal uint64. Les migrations sont transactionnelles, la version est enregistrée dans PRAGMA user_version ; une base inconnue, corrompue, occupée en écriture ou de version future bloque l'ouverture. WAL, clés étrangères, requêtes paramétrées et extensions désactivées. Le module reste synchrone ; réserver les opérations longues au démarrage ou à un chemin borné.

Commande de préparation et de contrôle local (le répertoire de données doit être absolu et dédié ; la commande crée ou migre la base, ce n'est pas un contrôle en lecture seule) :

```sh
npm run build --prefix apps/gateway
CDEFENSOR_DATA_DIR="$(mktemp -d)" npm run check:storage --prefix apps/gateway
node --test tests/integration/storage.test.mjs
```

Sans CDEFENSOR_DATA_DIR, le chemin cible est /data. Les tests utilisent uniquement des répertoires temporaires. La contention d'écriture échoue immédiatement ; cette garantie ne constitue pas un verrou de processus unique. Le cycle de vie Discord est introduit dans la tranche suivante. Ne pas exécuter une migration sur des données de production sans autorisation et sauvegarde.

## Préparation du Gateway (M02)

DISCORD_TOKEN est lu uniquement depuis l'environnement ; il est traité comme une valeur opaque, non vide et sans espaces ni caractères de contrôle. Aucun token n'est enregistré ou affiché par le contrôle. CDEFENSOR_DATA_DIR doit être un chemin absolu dédié (défaut /data). La commande npm run check:gateway --prefix apps/gateway valide la configuration puis ouvre et ferme le stockage ; elle crée ou migre la base, sans authentification Discord ni requête réseau. Elle ne confirme pas la validité distante du token et ne démarre pas le bot.

Le stockage maintient une transaction BEGIN IMMEDIATE dans gateway-lock.sqlite, distincte de la base métier. Une seconde ouverture du même répertoire échoue immédiatement. La fermeture libère la réservation ; après arrêt brutal, SQLite et le système libèrent les verrous. Le fichier gateway-lock.sqlite reste sur le volume : ne jamais le supprimer, renommer ni remplacer pendant l'exécution. Cette garantie exige le même répertoire persistant et un filesystem avec verrouillage SQLite fiable ; elle ne protège pas deux volumes distincts ni des programmes contournant le protocole. Aucun support multi-instance.

Tests sur répertoire temporaire, sans token réel :

```sh
npm run build --prefix apps/gateway
node --test tests/integration/storage.test.mjs tests/integration/gateway-startup.test.mjs
```

## Runtime Discord (M02)

Discord.js 14.28.1 (Apache-2.0, Node compatible, release du 3 novembre 2026) est la seule nouvelle dépendance directe, nécessaire au protocole Gateway Discord. Un shard, intents Guilds et GuildMembers (privilégié, nécessaire aux arrivées) ; aucun intent de présence ou de contenu de message, aucune commande ni sanction. Le Gateway enregistre les IDs connus à la disponibilité et lors des nouvelles adhésions à un serveur, sans effacer l'historique à la déconnexion. Les logs de santé sont des codes fixes, sans détails d'erreur ni token. La reconnexion est gérée par Discord.js ; une indisponibilité de 60 secondes déclenche l'arrêt. SIGINT/SIGTERM déclenchent la fermeture, bornée à 10 secondes ; le login en vol doit se terminer avant destroy, en cas d'échec, le processus se termine sans libérer prématurément le verrou. Les tests simulent les événements du client et n'utilisent aucun réseau ni token réel.

Après installation verrouillée, compilation et préparation du binding Rust Linux décrit plus haut, npm run start --prefix apps/gateway lance une connexion réelle si DISCORD_TOKEN est fourni. Ne pas l'exécuter sur un serveur réel sans autorisation explicite. Le test ciblé (binding Rust compilé) est node --test tests/integration/discord-lifecycle.test.mjs. Le traitement des événements de sécurité, la backpressure métier, l'autorisation et les permissions restent hors de cette tranche.

## Flux member_joined (M02)

Activer l'intent Server Members dans le portail Discord uniquement avant un test réel autorisé ; une autorisation supplémentaire peut être nécessaire selon les règles de Discord. Aucun accès aux présences ni au contenu des messages. Le Gateway charge l'addon Rust depuis le chemin fixe du build Linux avant connexion et refuse de démarrer si le chargement échoue. Il transmet seulement les sept champs du contrat member_joined v1, sans nom, contenu, token ou profil. L'heure est joinedTimestamp, jamais une heure inventée pour un événement partiel.

File FIFO globale de 256 événements normalisés, traitement synchrone Rust par lots de 16 entre tours de boucle. Le serveur doit être disponible dans le cache et connu du stockage au traitement. Une entrée invalide, une erreur native ou la saturation arrête le Gateway avec état DEGRADED, sans sanction. Les événements reçus avant READY ou durant DEGRADED ne sont pas analysés ; les tâches en attente sont annulées sur perte de connexion ou arrêt. READY décrit la disponibilité du transport, pas la complétude des événements. M03 introduit le journal durable décrit ci-dessous ; aucune prétention à un comptage fiable après reconnexion. La réconciliation et les décisions restent à M03/M05. Le résultat de validation Rust ne crée aucune autorisation. La limite couvre la file applicative et non les files internes de Discord.js.

## Consultation des accès (M02)

La commande cdefensor-access est une consultation, jamais une autorisation de sanction. Sa définition Discord se trouve dans apps/gateway/src/commands/cdefensor-access.json ; elle n'est pas enregistrée automatiquement. L'enregistrement sur un serveur de test requiert une autorisation explicite. Le Gateway vérifie le serveur courant et sa disponibilité, relit par REST le serveur, ses rôles et le membre appelant, puis seulement si autorisé le membre ciblé et le bot. La hiérarchie compare la position et, à égalité, l'ID exact (le plus petit est supérieur), avec @everyone en bas. Le propriétaire, le demandeur et le bot sont protégés comme cibles. Les trois tiers owner, Administrator et ManageGuild n'accordent aucun droit de mutation dans cette tranche. Les lectures ne sont pas un snapshot atomique Discord ; toute future action doit revalider ses propres conditions.

Réponse éphémère, catalogue fr/en/de, aucune donnée brute dans les erreurs. Une seule consultation active globalement ; les interactions supplémentaires ne sont pas mises en file ni acquittées. Les lectures REST ont un budget de 5 secondes après acquittement ; déconnexion et arrêt annulent la consultation et interdisent une réponse tardive, la fermeture attend le traitement en vol dans le délai existant. Une interaction non acquittée ou interrompue peut afficher un échec Discord. Les listes de confiance, permissions propres à chaque sanction et enregistrement des commandes restent hors de cette tranche.

## Exemptions de sécurité (M02)

La migration 002_guild_exemptions ajoute une clé composite guild_id/subject_kind/subject_id et une clé étrangère vers guilds. Elle conserve les données v1 et s'exécute dans la transaction de migration. Maximum 256 entrées par serveur, ajout/retrait idempotents, aucun cache métier. Le rôle @everyone est interdit. Les entrées des autres serveurs ne sont jamais consultées implicitement.

La définition cdefensor-exemptions.json permet add, remove et status sur member, role ou channel (ID textuel exact). Par choix conservateur, le propriétaire seul est autorisé, même si un administrateur voit la commande. Chaque opération relit le propriétaire actuel ; un ajout vérifie aussi l'existence de la cible dans le serveur puis relit le propriétaire. Les salons textuels, annonces, forums, médias et fils sont acceptés par ID exact, sans héritage. Un retrait de référence périmée ne nécessite pas que la cible existe encore. L'absence de réponse REST fiable ou une annulation avant écriture bloque la modification. Les lectures Discord ne sont pas atomiques. Une modification SQLite réussie reste durable même si la réponse Discord échoue.

Les membres et rôles de confiance serviront aux exemptions de sanctions, jamais à l'octroi de permissions ni à l'annulation des corrections autorisées ; les salons seront pris en compte uniquement par les politiques de contenu appropriées. Dans cette tranche, les exemptions sont enregistrées et consultables, aucune protection ne les applique encore. La commande n'est pas enregistrée automatiquement. Aucun appel Discord réel dans les tests.

```sh
npm run build --prefix apps/gateway
node --test tests/integration/storage.test.mjs tests/integration/exemptions.test.mjs
```

## Politiques des membres (M02)

La migration 003_member_policies crée une politique par serveur existant, et le trigger SQL en crée une pour chaque nouvelle inscription. Valeurs initiales : disabled, seuil 10 arrivées, fenêtre 60 secondes, révision 1. Ces valeurs sont des paramètres inactifs, pas des seuils de détection validés. La forme retournée correspond au contrat member-policy v1 ; cette version du stockage n'autorise que disabled et observe. La quarantaine nécessitera une migration ultérieure et une chaîne d'exécution vérifiée. Aucune détection de raid ni sanction n'est active ici.

La définition cdefensor-policy.json propose status (sans autres options) et set (révision attendue, mode, seuil et fenêtre obligatoires). Le propriétaire actuel est vérifié via REST avant toute lecture ou écriture. Les révisions sont incrémentées par une seule instruction SQL conditionnelle : un ancien formulaire ne peut pas écraser une modification plus récente. Chaque set accepté incrémente la révision, même si les valeurs sont identiques. La limite est l'entier sûr JavaScript ; aucun retour à zéro. Les exemptions sont stockées séparément : toute future action doit relire leurs valeurs et les autres conditions d'autorisation, en plus de la révision de politique. La commande reste non enregistrée sur Discord.

```sh
npm run build --prefix apps/gateway
node --test tests/integration/member-policy.test.mjs
```

## Journal des arrivées (M03)

La migration 004_member_events conserve les arrivées validées par Rust uniquement si la politique actuelle est observe. Une entrée contient l'UUID, le serveur, le membre, l'instant d'arrivée UTC, le booléen bot et la révision de politique au moment de l'enregistrement. Le triplet serveur/membre/instant d'arrivée distingue les adhésions successives ; une livraison répétée retrouve l'UUID initial et n'écrase pas la révision originale. Une contradiction du booléen bot est rejetée. Les événements hors fenêtre (24 h passées ou plus de 60 s dans le futur) ne sont pas enregistrés. La déduplication est garantie uniquement dans cette fenêtre et pour les observations persistées.

Plafonds conservateurs initiaux : 10 000 lignes par serveur, 100 000 au total. La saturation bloque les nouvelles écritures et arrête le Gateway via son chemin de dégradation existant ; aucune éviction silencieuse. La purge logique retire les lignes de 24 h ou plus au démarrage et chaque minute pendant l'exécution. En cas d'arrêt prolongé, elle reprend au redémarrage ; elle ne garantit pas l'effacement physique dans le WAL, les pages libres ou les sauvegardes. Ces bornes et le coût de la purge/du comptage doivent être mesurés avant usage opérationnel. La désactivation empêche les nouveaux enregistrements ; les lignes existantes expirent normalement. Aucun contenu, nom, token ou profil conservé. Pas de replay de sanctions ni de garantie de complétude. Les futures décisions doivent vérifier la politique et les exemptions actuelles.

## Première proposition d'incident (M03)

La migration 005_member_observations ajoute une proposition de revue et un incident dans une même ligne, avec deux UUID distincts, un événement source unique et une clé étrangère en cascade. Le contexte serveur/membre/révision est celui de l'événement, non une copie indépendante. L'horodatage de décision sert aussi à l'ouverture de l'incident. Les preuves conservées sont le nombre de membres distincts, le seuil et la fenêtre. La purge de l'événement supprime ces observations ; aucune conservation indépendante n'est promise.

Le Gateway compte les membres distincts observés dans la fenêtre (maintenant - window_seconds, maintenant], uniquement pour le serveur et la révision courants, avec et sans l'événement nouveau. Rust propose review seulement lors d'un franchissement de seuil. Le Gateway attribue les UUID et persiste l'événement et la proposition/incident dans une transaction commune. Une erreur native, une réponse invalide ou un changement de révision annule l'ensemble. Les doublons, les arrivées hors fenêtre et les politiques désactivées ne déclenchent pas de proposition. Les événements historiques ne sont pas rejoués à la migration. Ce signal est indicatif, ne prouve ni un raid ni l'identité d'un attaquant, et ne déclenche aucun effet Discord. La détection complète, les fenêtres sous charge, les incidents agrégés et les protections restent à M05. Les exemptions seront revalidées pour toute éventuelle action.

## Revue humaine des incidents (M03)

La commande cdefensor-incidents (définition versionnée, non enregistrée) permet au propriétaire actuel de lister les cinq dernières observations non expirées, de préparer un acquittement par UUID d'incident, puis de confirmer ou annuler par UUID d'action. Réponse éphémère, fr/en/de, vérification REST fraîche et même limite de concurrence que les autres commandes. Aucun identifiant de membre dans la liste.

La migration 006_incident_reviews impose une intention locale unique par incident et un UUID stable. Les états sont pending, succeeded (acquittement enregistré) et cancelled (annulation explicite). Une confirmation répétée est idempotente et un état terminal ne peut pas être inversé. Le propriétaire actuel peut résoudre une préparation antérieure après un transfert de propriété ; les deux acteurs sont conservés. Une préparation survit à un redémarrage sans être exécutée automatiquement. Une réponse Discord perdue ne modifie pas le résultat SQLite. Les observations sont historiques : le changement de politique ne transforme pas leur acquittement en action de sécurité. Les intentions expirent et sont purgées avec leur incident source, selon la rétention existante de 24 h. Ce stockage n'autorise aucune quarantaine, correction ou sanction. Les états failed/unknown/reconciled et la réconciliation d'un effet Discord seront introduits avec une action externe effective, pas avec un acquittement atomique local.

## Attribution d'audit des arrivées de bots (M03)

L'opération audit de cdefensor-incidents consulte uniquement le journal BOT_ADD de l'incident source lorsqu'il concerne une arrivée de bot. Le bot doit disposer de VIEW_AUDIT_LOG ; aucune permission n'est modifiée automatiquement. Une seule lecture REST d'au plus 100 entrées, filtrée sur le type et bornée par l'ID temporel supérieur ; fenêtre initiale de 30 secondes avant/après l'arrivée, consultation au plus tôt 60 secondes après celle-ci. Une page pleine, un identifiant invalide, plusieurs correspondances, une cible/acteur manquant pertinent ou aucun résultat donnent une attribution incertaine. Les actions propres au bot sont ignorées. La réponse est une correspondance possible, jamais une preuve d'attaque ni une autorisation de sanction. Une page non pleine ne garantit pas la complétude du journal ; publication retardée ou absence de données restent possibles.

Le propriétaire est contrôlé à nouveau après la lecture et l'incident doit toujours appartenir au serveur et ne pas avoir expiré. Aucun acteur, motif brut ou journal d'audit n'est conservé ; seul l'ID éventuel est affiché en réponse éphémère au propriétaire. Aucun nouveau privilège, abonnement Gateway audit, mutation ou appel réel dans les tests. Référence API : https://docs.discord.com/developers/resources/audit-log . Les autres types d'audit et la réconciliation des mutations restent à implémenter avec leur usage.

## Diagnostic préalable au timeout (M03)

L'option booléenne timeout de cdefensor-access ajoute une consultation réservée au propriétaire actuel. Elle examine la hiérarchie du demandeur et du bot, ModerateMembers (ou Administrator) pour les acteurs concernés, et protège les cibles administrateurs. Les membres et rôles de confiance du serveur courant sont relus dans SQLite à partir des rôles Discord fraîchement obtenus ; une exemption de salon ne constitue pas une exemption de sanction de membre. Le propriétaire est vérifié avant et après le diagnostic. Les autres consultations de droits restent accessibles selon leurs règles existantes.

Même si les conditions inspectées sont réunies, aucun timeout n'est exécuté ou autorisé. Le diagnostic n'est pas une transaction atomique Discord, ne réserve pas de sanction et ne constitue pas un jeton réutilisable d'autorisation. Une future mutation doit disposer d'une politique explicite, d'une nouvelle autorisation, d'une intention durable et d'une réconciliation ; ces étapes restent à implémenter. Aucun nouveau privilège Discord ni migration de stockage dans cette tranche.

## Timeout manuel borné (M03)

La commande cdefensor-timeout est versionnée mais non enregistrée. Elle est distincte du détecteur : aucune arrivée de membre ne déclenche un timeout. Pour préparer ou confirmer, le déploiement doit définir CDEFENSOR_MANUAL_TIMEOUT_GUILD avec l'ID exact d'un unique serveur autorisé (absent par défaut). Le propriétaire actuel doit avoir acquitté un incident source humain de la révision observe actuelle, sélectionner explicitement le membre source, puis confirmer une infraction vérifiée indépendamment avec verified=true. Une observation de seuil n'est pas une preuve. La préparation expire après deux minutes, la durée de timeout est fixée à 60 secondes. Les autorisations, exemptions, adhésion et état précédent sont contrôlés à nouveau. Aucun timeout déjà actif n'est remplacé volontairement. Discord ne fournit pas de compare-and-swap pour ce PATCH : une modification administrative concurrente entre dernière lecture et écriture reste possible. Ne pas activer sur un serveur réel avant validation autorisée et acceptation de ce risque résiduel.

La migration 007 conserve un UUID par incident et interdit deux actions pending/unknown sur le même membre dans le serveur. Avant le PATCH unique, l'état devient unknown durablement ; après redémarrage aucune écriture n'est rejouée. Réponse concordante = succeeded, rejet API certain = failed, autres erreurs = unknown. La réconciliation est une lecture seule : concordance de l'état attendu ou, après expiration plus 60 s, effet non établi ; elle ne prouve pas l'auteur de l'effet et ne supprime ni ne prolonge le timeout. L'expiration naturelle est la seule libération automatique. Les lectures status/reconcile restent disponibles au propriétaire même si l'activation est retirée. Les états unknown survivent à la purge des observations et ne sont jamais évincés automatiquement ; capacité initiale 256 actions par serveur, 10 000 au total. La résolution conserve son acteur (sauf expiration automatique) et son instant ; les états terminaux expirent 24 h après résolution. Un changement d'adhésion n'est jamais une preuve d'effet. Les retries REST 5xx/transport sont désactivés et les limites de débit PATCH provoquent un refus, pas un retry automatique. Aucun test réel Discord.

### Récupération des intentions de timeout (M03)

L'opération list de cdefensor-timeout retrouve les actions pending non expirées et unknown, même si l'activation du timeout a été retirée ou l'incident source purgé. Sans ID, première page de cinq actions, ordonnée par date de préparation puis UUID ; l'ID de curseur fourni permet de lire la page suivante dans le même serveur. Le curseur doit encore exister, sinon recommencer sans ID. Le propriétaire est revérifié avant la réponse ; les opérations status affichent aussi les états précédent et demandé. Aucun rejeu et aucune mutation Discord pendant list/status/reconcile.

Les tests SIGKILL utilisent un vrai processus enfant et une base SQLite temporaire ; le transport Discord est simulé, avec un fichier témoin de l'effet après le point de persistance unknown. Ils couvrent l'arrêt avant et après effet, la reprise de réservation et la réconciliation. Une modification admin discordante ne peut pas être écrasée par cette réconciliation en lecture seule. La course entre dernière lecture et PATCH initial reste impossible à éliminer avec cette API ; aucune validation réelle ni garantie de résistance à une panne matérielle n'est revendiquée.

## Aperçu de restriction réversible (M03)

La commande cdefensor-quarantine-preview, non enregistrée, propose au propriétaire un aperçu de restriction individuelle du seul bit SendMessages dans un seul salon textuel du serveur courant (hors fils). Le Gateway relit l'appartenance, la hiérarchie et le propriétaire, puis compare deux lectures de la règle individuelle. Un changement constaté entraîne un refus. Le plan conserve précisément les bitfields allow/deny de la règle existante et distingue l'absence de règle d'une règle présente mais vide. La proposition supprime uniquement SendMessages de allow et l'ajoute à deny ; si déjà refusé, aucun changement proposé. La restauration représentée reprend exactement la règle antérieure, ou l'absence antérieure de règle.

Ce n'est pas encore une quarantaine effective : aucun calcul des permissions effectives, aucune décision d'éligibilité de sanction, aucune persistance ni mutation Discord. La vérification des permissions propres à la modification, des exemptions, de l'intention durable et des conflits de libération sera obligatoire avant toute activation. Les administrateurs peuvent contourner les règles de salon ; les fils ont leurs propres permissions. Un aperçu ne prouve donc pas l'efficacité d'une restriction. Les bitfields au-delà de uint64 sont refusés sans troncature. Références : https://docs.discord.com/developers/topics/permissions et https://docs.discord.com/developers/resources/channel .

### Plans locaux persistants de restriction (M03)

La commande cdefensor-quarantine-preview accepte preview (défaut), save, check et discard. Preview/save exigent les IDs du membre et du salon ; check/discard exigent uniquement l'UUID du plan. Save requiert le propriétaire actuel, la hiérarchie, un membre non administrateur et non exempté par membre ou rôle, et ManageRoles ou Administrator au niveau serveur pour le bot. Cette vérification conservatrice ne calcule pas les permissions effectives du salon et n'autorise aucune mutation. Un refus SendMessages préexistant ne produit pas de plan.

La migration 008 conserve les masques antérieur et proposé sans perte de précision, et l'absence de règle séparément de la règle vide. Un plan par serveur/salon/membre, 32 plans par serveur, 1000 au total, expiration après 10 minutes ; une nouvelle demande identique du même propriétaire retrouve le même UUID, sans prolonger la durée. Un plan divergent doit être supprimé explicitement avant un nouvel enregistrement. La purge intervient au démarrage et chaque minute. Check relit la règle et indique si elle est inchangée, identique à la proposition ou conflictuelle ; une correspondance n'attribue pas l'effet au bot. Discard supprime uniquement le plan local. Aucun plan n'est exécutable, aucune modification Discord ni confirmation de sanction. Une future intention d'action devra conserver l'état précédent indépendamment de cette rétention et vérifier les permissions effectives et les conflits de restauration.

### Permissions du salon avant enregistrement (M03)

Le diagnostic calcule les bits pertinents de permission du salon textuel à partir des permissions serveur et des règles everyone, rôles agrégés (allow après deny), puis membre. Administrator au niveau serveur contourne ces règles ; ViewChannel absent rend SendMessages inutilisable. Le résultat ne prédit pas la capacité réelle de publier (timeout, filtrage d'adhésion, autres restrictions et fils exclus). Deux lectures du salon doivent donner le même état individuel et les mêmes conclusions de permission. Les rôles proviennent d'une lecture REST préalable, non d'une transaction atomique Discord.

Save refuse une cible déjà privée d'envoi selon ces bits, un plan qui ne réduit pas ce droit, un administrateur ou un membre/rôle de confiance. Le bot doit disposer de ManageRoles au serveur et dans le salon, pouvoir voir le salon et posséder au niveau serveur tous les bits des masques antérieur et proposé. Ce choix conservateur n'exploite pas les exceptions de l'API liées au parent ou aux règles ManageRoles. Les droits réels de mutation, la synchronisation de catégorie et une nouvelle autorisation doivent être vérifiés avant une éventuelle exécution. Aucun plan n'est exécutable. Références : https://docs.discord.com/developers/topics/permissions et https://docs.discord.com/developers/resources/channel#edit-channel-permissions .

### Restriction individuelle manuelle et libération (M03)

La commande cdefensor-quarantine (non enregistrée) permet apply, release, reconcile, status et list. Elle n'est pas une quarantaine globale. Apply nécessite CDEFENSOR_MANUAL_QUARANTINE_GUILD (un ID de serveur, absent par défaut), un plan save de moins de dix minutes capturé dans un salon textuel sans catégorie, le propriétaire préparateur actuel, la même adhésion et la même révision observe, une infraction vérifiée indépendamment (verified=true), et une nouvelle lecture des permissions/exemptions. Les anciens plans sans adhésion/révision ne peuvent pas être promus. Aucun événement de raid ne déclenche cette action.

La migration 009 promeut le plan en action durable dans une transaction SQLite et conserve les deux masques, la cible et les acteurs/instants. Une action inconnue est persistée avant le PUT ; une seule requête, puis vérification de la règle. Une libération explicite vérifiée par le propriétaire est possible même si l'activation a été retirée, seulement si l'application a été confirmée et si la règle actuelle correspond exactement à la proposition, avec la même adhésion, un salon sans catégorie et les droits du bot. Elle conserve les autres bits et restaure la règle précédente ou supprime uniquement la règle créée. L'état release_unknown est persisté avant PUT/DELETE. Un échec incertain n'est jamais rejoué. Reconcile ne fait qu'une lecture : l'état initial observé clôture une action confirmée ; pour une action incertaine, il faut en plus attendre au moins 60 s après la dernière intention et confirmer une résolution vérifiée indépendamment (verified=true). Ce délai ne prouve pas l'absence d'effet tardif. La proposition observée après un effet incertain ne prouve pas l'auteur et ne permet pas une libération, une divergence conserve l'action ouverte sans écriture. List retrouve toutes les actions non résolues du serveur (32 maximum), avec symboles compacts et légende localisée. Capacité totale 1000, les actions ouvertes n'expirent pas automatiquement ; les états terminaux expirent 24 h après mise à jour. Aucun retrait automatique de restriction, intervention humaine requise. Les retries REST de PUT/DELETE sont désactivés et les limites de débit entraînent un refus.

Discord n'offre pas de compare-and-swap pour les overwrites. Une course admin entre dernière lecture et écriture reste possible, ainsi que des changements d'adhésion, de rôles ou de catégorie. L'absence de catégorie réduit les risques de désynchronisation sans les éliminer. Ne pas activer sans validation réelle autorisée, procédure de récupération manuelle et acceptation du risque résiduel. Les tests utilisent uniquement des données et effets simulés.

### Reprise et audit des restrictions (M03)

Les opérations apply et release relisent l'adhésion, les rôles et les permissions serveur du membre et du bot entre les deux lectures du salon. Une divergence détectée bloque la mutation. Une exemption de salon bloque la restriction, mais ni cette exemption ni une exemption membre/rôle ne bloquent une libération corrective dont l'état et les permissions concordent. La vérification après écriture exige aussi un salon toujours sans catégorie. Le statut privé expose les acteurs et dates d'intention et de dernière transition persistés (pas de journal brut Discord). Les tests SIGKILL utilisent un vrai processus enfant et SQLite, avec un fichier témoin de l'état Discord simulé ; aucun accès réseau. Ils vérifient les deux côtés de chacune des mutations d'application et de libération. Le contrôle renforcé ne constitue pas un CAS ; des changements entre la dernière lecture et l'effet, ou des effets tardifs, restent possibles. Une restriction incertaine encore présente nécessite une intervention manuelle vérifiée.

### Consultation commune de l'audit local (M03)

La commande cdefensor-audit, non enregistrée, expose au propriétaire les derniers états conservés des acquittements, timeouts et restrictions. Cinq lignes par page, curseur de tri (instant, type, UUID), ordre décroissant par instant puis type et UUID ; la vue évolue avec les mises à jour et ne constitue pas un snapshot figé. Chaque ligne contient uniquement type, UUID d'action, état, date disponible dans le journal (préparation pour un timeout non résolu, résolution ou dernière transition sinon) et acteur (ou expiration automatique). Les IDs de cible, masques, contenu brut, motifs Discord et tokens sont exclus. L'UUID permet au propriétaire de consulter les détails via la commande spécialisée. La propriété est vérifiée avant et après lecture et la réponse est éphémère. Le Gateway conserve un seul traitement de commande à la fois et accepte au plus une consultation audit par seconde globalement ; les demandes excédentaires sont ignorées comme les commandes concurrentes.

La projection n'ajoute pas de données ni de rétention : l'expiration logique est respectée même avant la purge périodique, et les effets non résolus restent visibles. Ce n'est pas un journal append-only de toutes les transitions, ni un audit exhaustif de Discord, ni une preuve d'attribution. Aucun nouveau privilège, migration ou appel de modération. La purge physique des pages/WAL/sauvegardes et les politiques de conservation en production restent ouvertes.

### Gravité indicative et priorité des revues (M03)

La migration 010 conserve la gravité indicative du signal d'arrivée avec les preuves de seuil et de fenêtre existantes. Rust classe uniquement un franchissement valide : elevated si au moins dix membres distincts ont été observés et si leur nombre est au moins égal à la durée de la fenêtre en secondes ; moderate sinon. C'est une heuristique initiale de tri non calibrée, pas une mesure de dommage, une probabilité de raid ou une sanction. Les anciennes observations restent unclassified. La gravité est fixée lors de la décision, sans recalcul après changement de politique.

La liste propriétaire cdefensor-incidents affiche le motif, la gravité, le nombre de membres, le seuil et la fenêtre. Elle privilégie les revues non acquittées ou en attente, puis elevated, moderate, unclassified et enfin la récence (UUID pour départager). Les revues terminales viennent après les ouvertes. La limite existante de cinq résultats reste en place ; ce n'est pas encore une file exhaustive ni une corrélation multi-détecteurs. Aucun changement de contrat v1 : la gravité est une métadonnée locale de tri, pas une nouvelle recommandation Rust de sanction.

### Corrélation temporelle et file paginée (M03)

La liste cdefensor-incidents regroupe logiquement les observations encore retenues par serveur, révision de politique, motif et tranche UTC fixe de durée max(300 secondes, fenêtre de détection). Le début de tranche est calculé à partir de decided_at ; les observations de part et d'autre d'une frontière ne sont pas regroupées. Le compteur concerne les incidents retenus, non le nombre total de membres ou d'attaquants. Il inclut les revues terminales et les autres pages, mais exclut les sources expirées. Cette projection ne crée aucune table ou donnée personnelle supplémentaire, ne fusionne ni UUID ni revues et n'affirme pas de causalité commune. Un groupe peut évoluer avec la rétention. Les limites de charge existantes s'appliquent, le coût de la requête reste à mesurer avant production.

La liste est paginée par cinq, selon l'état ouvert/terminal, la gravité, la date décroissante et l'UUID décroissant. Le curseur fourni dans la réponse est utilisable avec operation=list, sans ID. Une nouvelle vérification propriétaire précède la réponse. Le curseur n'est pas une autorisation ; toutes les requêtes restent bornées au serveur courant. La file peut évoluer entre deux pages (nouveaux incidents, changement d'état, expiration) : aucun snapshot stable n'est promis, et une lecture peut manquer un élément déplacé ; recommencer sans curseur pour rafraîchir. La corrélation est informative, sans effet Discord ni extension des contrats v1.

### Observation des arrivées de bots (M03)

La migration 011 élargit la typologie locale des observations et préserve les UUID de décision, incident et revue ainsi que leurs états. En mode observe, une arrivée de bot nouvellement enregistrée dans la fenêtre active peut produire BOT_ARRIVAL_OBSERVED même sans franchissement de seuil. Si le même événement franchit le seuil, RAID_THRESHOLD_EXCEEDED reste prioritaire : un seul incident et une seule revue locale par événement. Le nouveau type est unclassified et ne signifie pas que le bot est non autorisé. Les autres preuves (nombre de membres, seuil et fenêtre) restent minimisées ; aucune réévaluation rétroactive, aucune sanction, aucun nouveau droit.

La commande incidents audit réutilise la recherche BOT_ADD bornée (cible, action et fenêtre, page unique, ambiguïté sans attribution) pour ces arrivées isolées. Le contexte source est comparé après la recherche et la vérification propriétaire. Les données acteur ne sont pas persistées ; une correspondance n'est pas une preuve d'infraction. Le timeout manuel reste limité aux incidents humains de seuil acquittés, avec ses autres conditions existantes. La couverture d'audit d'autres types d'action Discord et les politiques de bots autorisés restent ouvertes. Le motif local ne modifie pas les contrats v1.

### Politique locale des bots (M03)

La commande cdefensor-bots, non enregistrée, permet status, enable, disable, add et remove. Les modifications nécessitent la révision courante de la politique membre ; add/remove exigent un ID décimal exact, préautorisé par le propriétaire sans recherche de compte externe. Au plus 32 IDs par serveur ; liste désactivée par défaut, conservée lorsqu'elle est désactivée. Chaque modification valide augmente la révision commune, y compris une demande identique ; les plans et preuves liés à une ancienne révision ne sont pas renouvelés. La liste ne confère aucune permission Discord ni exemption de sanction.

En mode observe et dans la fenêtre active, un incident de bot conserve le résultat de comparaison au moment de la décision (listed, unlisted ou not_evaluated si liste désactivée). Les humains et observations historiques restent not_evaluated. Le résultat est une métadonnée locale, indépendante du motif de seuil ou d'arrivée ; un bot absent de la liste n'est pas nécessairement malveillant. Aucun recalcul rétroactif, aucune action automatique. La politique de bots ne modifie pas les contrats v1. Le propriétaire est vérifié avant toute modification et avant divulgation de la liste ; une perte de réponse ne rollback pas une modification locale déjà validée.

### Observation et attribution des permissions de rôles (M03)

La migration 013 conserve uniquement UUID d'observation, serveur, rôle, heure locale de réception Gateway, révision de politique et masques décimaux avant/après lorsque les permissions d'un rôle changent en mode observe. Aucun nom, acteur, contenu brut ou sanction. Journal incomplet par construction : les événements manqués, doublons et mises à jour hors connexion ne sont pas reconstruits. Un doublon strict (même serveur, rôle, milliseconde et transition) n'ajoute pas de ligne. Limites 128 par serveur et 4096 global, nouvelles observations ignorées à saturation, rétention logique 24 h et purge périodique. Une répétition détectée de la même transition à 60 s de distance empêche l'attribution.

La commande cdefensor-role-audit (non enregistrée) liste les cinq dernières observations retenues d'un rôle exact (operation=list, id du rôle), ou examine un UUID d'observation (operation=inspect). Le propriétaire est vérifié avant et après lecture, cadence commune avec cdefensor-audit. La recherche ROLE_UPDATE utilise une seule page bornée, fenêtre ±30 s autour de la réception et délai minimal de 60 s. Une correspondance exige la cible et les masques avant/après exacts, un seul acteur valide ; une entrée ambiguë, tronquée, dupliquée ou sans preuve de changement de permissions ne donne pas d'acteur. Les actions propres sont ignorées pour l'attribution, aucune identité d'acteur persistée. Ce n'est pas une preuve de causalité, une reconstruction de rôles ni une autorisation de sanction. L'accès réel nécessite VIEW_AUDIT_LOG ; aucune permission supplémentaire accordée. Référence : https://docs.discord.com/developers/resources/audit-log .

### Observation des changements individuels de rôles des membres (M03)

La migration 014 ajoute un journal factuel distinct pour l'ajout ou le retrait d'un seul rôle, en mode observe. Le Gateway compare les collections de rôles de deux états non partiels du même membre, serveur et instant d'adhésion, en excluant les changements multiples, l'absence de @everyone et les états sans adhésion connue. Les collections Discord.js dépendent du cache : elles peuvent être incomplètes ; ce journal n'est pas une reconstruction exhaustive des adhésions. Les données retenues sont l'UUID, serveur, membre, rôle, direction, instant d'adhésion, réception et révision. Aucun nom de rôle ni acteur persisté. Limites séparées de 128 lignes par serveur et 4096 global, rétention logique 24 h, doublons stricts ignorés et nouvelles lignes ignorées à saturation.

La commande cdefensor-role-audit accepte list-member (ID membre) et inspect-member (UUID). Une correspondance MEMBER_ROLE_UPDATE exige une seule entrée dans la fenêtre ±30 s après délai minimal 60 s, cible, direction $add/$remove et ID de rôle exacts, après le début d'adhésion observé. Les entrées multi-rôles, incomplètes, répétitions proches ou intégrations signalées ne permettent pas d'attribuer l'effet à un acteur. Les acteurs propres sont ignorés. Les noms et les réponses brutes ne sont jamais affichés ni persistés. Le propriétaire est revérifié et la source comparée après consultation. Aucun droit de correction ou sanction n'est déduit ; aucune modification Discord. Référence : https://docs.discord.com/developers/resources/audit-log .

### Priorité des changements de permissions sensibles (M03)

La migration 015 conserve la gravité indicative des modifications directes de permissions de rôles. Rust compare les masques décimaux uint64 et classe uniquement les bits nouvellement accordés : critical pour Administrator, elevated pour KickMembers, BanMembers, ManageChannels, ManageGuild, ManageMessages, ManageRoles, ManageWebhooks ou ModerateMembers, other sinon. Other ne signifie pas absence de risque ; les bits non sélectionnés, les retraits et les permissions effectives des membres ne sont pas classés ici. La liste est un choix initial de tri, pas une politique de sanction. Les anciennes observations restent unclassified. Le Gateway refuse tout résultat de classification inconnu et conserve les preuves originales.

La commande cdefensor-role-audit accepte priority (sans ID, curseur facultatif). Elle présente cinq observations critical/elevated par page, priorité puis date et UUID décroissants. Les données restent bornées au serveur et à leur rétention 24 h, même avant purge. La lecture évolue avec les nouvelles observations et ne constitue pas un snapshot. Le classement ne prouve ni attaque, ni élévation effective d'un membre, ni attribution ; les corrections restent désactivées. Référence des bits : https://docs.discord.com/developers/topics/permissions .
