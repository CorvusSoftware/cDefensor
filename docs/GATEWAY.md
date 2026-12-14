# Gateway Discord, stockage et configuration

## Stockage SQLite (M02)

Node fournit le module node:sqlite, sans ORM ni nouvelle dépendance. Le Gateway seul ouvre le stockage métier. La première migration contient uniquement les identifiants de serveurs, en texte décimal uint64. Les migrations sont transactionnelles, la version est enregistrée dans PRAGMA user_version ; une base inconnue, corrompue, occupée en écriture ou de version future bloque l'ouverture. WAL, clés étrangères, requêtes paramétrées et extensions désactivées. Le module reste synchrone ; réserver les opérations longues au démarrage ou à un chemin borné.

À chaque ouverture de la base métier, avant les migrations et les purges, le Gateway exige que SQLite confirme `PRAGMA secure_delete = ON` et `PRAGMA journal_size_limit = 0`. Sinon, il refuse le démarrage et libère la réservation du répertoire.

- SQLite met à zéro les données supprimées dans les pages des tables ordinaires. En mode WAL, les modifications rejoignent le fichier principal lors du checkpoint.
- SQLite tronque le journal WAL lors de sa réinitialisation. Un lecteur qui conserve un instantané peut retarder cette étape. Un journal actif peut donc dépasser zéro octet. Le Gateway ne force aucun checkpoint lors des purges.

Ces réglages peuvent augmenter les écritures. Leur coût sous charge reste à mesurer. Ils ne nettoient pas rétroactivement les traces antérieures à leur activation et ne garantissent pas l’effacement sur le support physique, dans les instantanés ou dans les sauvegardes.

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
