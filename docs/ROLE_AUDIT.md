# Audit des rôles et permissions

## Observation et attribution des permissions de rôles (M03)

La migration 013 conserve uniquement UUID d'observation, serveur, rôle, heure locale de réception Gateway, révision de politique et masques décimaux avant/après lorsque les permissions d'un rôle changent en mode observe. Aucun nom, acteur, contenu brut ou sanction. Journal incomplet par construction : les événements manqués, doublons et mises à jour hors connexion ne sont pas reconstruits. Un doublon strict (même serveur, rôle, milliseconde et transition) n'ajoute pas de ligne. Limites 128 par serveur et 4096 global, nouvelles observations ignorées à saturation, rétention logique 24 h et purge périodique. Une répétition détectée de la même transition à 60 s de distance empêche l'attribution.

La commande cdefensor-role-audit (non enregistrée) liste les cinq dernières observations retenues d'un rôle exact (operation=list, id du rôle), ou examine un UUID d'observation (operation=inspect). Le propriétaire est vérifié avant et après lecture. Le délai minimal de 1 000 ms entre démarrages est partagé avec cdefensor-audit et l’opération audit de cdefensor-incidents. La recherche ROLE_UPDATE utilise une seule page bornée, fenêtre ±30 s autour de la réception et délai minimal de 60 s. Une correspondance exige la cible et les masques avant/après exacts, un seul acteur valide ; une entrée ambiguë, tronquée, dupliquée ou sans preuve de changement de permissions ne donne pas d'acteur. Les actions propres sont ignorées pour l'attribution, aucune identité d'acteur persistée. Ce n'est pas une preuve de causalité, une reconstruction de rôles ni une autorisation de sanction. L'accès réel nécessite VIEW_AUDIT_LOG ; aucune permission supplémentaire accordée. Référence : https://docs.discord.com/developers/resources/audit-log .

## Observation des changements individuels de rôles des membres (M03)

La migration 014 ajoute un journal factuel distinct pour l'ajout ou le retrait d'un seul rôle, en mode observe. Le Gateway compare les identifiants de rôles de deux états non partiels du même membre, serveur et instant d'adhésion, en excluant les changements multiples, l'absence de @everyone et les états sans adhésion connue. Discord.js 14.28.1 omet les rôles absents du cache dans roles.cache. Le Gateway valide donc le tableau interne `_roles` de chaque état et ignore la transition si ce format change ou contient des doublons. Un ajout unique sans rôle en cache reste non classé. Les données retenues sont l'UUID, serveur, membre, rôle, direction, instant d'adhésion, réception et révision. Aucun nom de rôle ni acteur persisté. Limites séparées de 128 lignes par serveur et 4096 global, rétention logique 24 h, doublons stricts ignorés et nouvelles lignes ignorées à saturation.

La commande cdefensor-role-audit accepte list-member (ID membre) et inspect-member (UUID). Une correspondance MEMBER_ROLE_UPDATE exige une seule entrée dans la fenêtre ±30 s après délai minimal 60 s, cible, direction $add/$remove et ID de rôle exacts, après le début d'adhésion observé. Les entrées multi-rôles, incomplètes, répétitions proches ou intégrations signalées ne permettent pas d'attribuer l'effet à un acteur. Les acteurs propres sont ignorés. Les noms et les réponses brutes ne sont jamais affichés ni persistés. Le propriétaire est revérifié et la source comparée après consultation. Aucun droit de correction ou sanction n'est déduit ; aucune modification Discord. Référence : https://docs.discord.com/developers/resources/audit-log .

### Limites communes aux deux journaux

Si une insertion ne crée aucune ligne, le journal concerné retire ses observations expirées et réessaie une seule fois si des lignes ont été retirées. Les doublons restent ignorés. À capacité réellement épuisée, les nouvelles observations sont ignorées sans évincer de preuve encore valide.

Pendant la dernière minute des 24 h de conservation, une répétition antérieure peut avoir été purgée. L’attribution reste alors incertaine sans requête Discord, même pour une observation isolée. La consultation de l’observation reste possible.

Une page de 100 entrées ne permet de rechercher un acteur que si les identifiants sont strictement décroissants et que la dernière entrée précède strictement le début de la fenêtre. Une entrée à la borne exacte laisse subsister un risque de troncature dans la même milliseconde.

## Priorité des changements de permissions sensibles (M03)

La migration 015 conserve la gravité indicative des modifications directes de permissions de rôles. Rust compare les masques décimaux uint64 et classe uniquement les bits nouvellement accordés : critical pour Administrator, elevated pour KickMembers, BanMembers, ManageChannels, ManageGuild, ManageMessages, ManageRoles, ManageWebhooks ou ModerateMembers, other sinon. Other ne signifie pas absence de risque ; les bits non sélectionnés, les retraits et les permissions effectives des membres ne sont pas classés ici. La liste est un choix initial de tri, pas une politique de sanction. Les anciennes observations restent unclassified. Le Gateway refuse tout résultat de classification inconnu et conserve les preuves originales.

La commande cdefensor-role-audit accepte priority (sans ID, curseur facultatif). Elle présente cinq observations critical/elevated par page, priorité puis date et UUID décroissants. Les données restent bornées au serveur et à leur rétention 24 h, même avant purge. La lecture évolue avec les nouvelles observations et ne constitue pas un snapshot. Le classement ne prouve ni attaque, ni élévation effective d'un membre, ni attribution ; les corrections restent désactivées. Référence des bits : https://docs.discord.com/developers/topics/permissions .

### Classement des attributions individuelles de rôles (M03)

La migration 016 conserve, uniquement pour un ajout individuel observé en mode observe, le masque décimal uint64 des permissions du rôle présent dans le cache du même serveur au moment de la réception. Le Guard Rust réutilise le classement des bits sensibles (critical pour Administrator, elevated pour les autres bits sélectionnés, other sinon). Un masque nul est other ; une preuve absente ou invalide dans le cache, un retrait ou une observation historique reste unclassified. L'observation factuelle demeure même sans masque. Le classement n'est pas recalculé après changement du rôle ou de la politique. La commande propriétaire list-member affiche la gravité et le masque conservés. Le cache peut être incomplet ou obsolète ; le masque ne prouve ni un gain de droits effectifs (autres rôles, propriétaire, overwrites), ni une infraction. Aucune sanction, attribution supplémentaire, lecture réseau ou extension de rétention.

### Retrouver les attributions sensibles du serveur

Le propriétaire peut utiliser `/cdefensor-role-audit operation:priority-member` sans fournir d’ID. La commande reste à enregistrer sur Discord dans un environnement autorisé. La réponse éphémère présente les ajouts individuels classés `critical` puis `elevated`, par date de réception et UUID décroissants à gravité égale. Chaque ligne indique l’UUID de l’observation, les identifiants du membre et du rôle, la gravité, la date UTC et le masque conservé. Les retraits et les ajouts non classés ou classés `other` restent consultables via `list-member`.

Chaque page contient au plus cinq observations des dernières 24 h. Pour continuer, reprendre le curseur affiché avec la même opération. Les curseurs de `priority` et de `priority-member` sont distincts. La liste évolue avec les arrivées et les expirations. Pour examiner une correspondance éventuelle dans le journal Discord, utiliser `inspect-member` avec l’UUID de l’observation.

Le Gateway vérifie le propriétaire avant et après lecture. La file utilise le classement enregistré à la réception. Elle ne prouve aucun gain effectif de droits et ne déclenche aucune sanction.

### Examiner les changements de permissions autour d’une attribution

Le propriétaire peut utiliser `/cdefensor-role-audit operation:context-member id:<UUID>` avec l’UUID d’un ajout obtenu via `priority-member` ou `list-member`, sans curseur. Les retraits et les ajouts sans masque en cache ne permettent pas ce rapprochement. Le Gateway vérifie le propriétaire avant et après lecture et répond de façon éphémère.

Les deux observations doivent dater des dernières 24 h et concerner le même serveur, le même rôle et la même révision de politique. Parmi les 128 changements de permissions sensibles (`critical` ou `elevated`) les plus proches, Guard compare le masque en cache de l’attribution aux masques du rôle. L’écart affiché correspond à la réception du changement moins la réception de l’attribution, en millisecondes.

- De -60 000 à -1 ms, le masque doit correspondre à celui qui suit le changement.
- De +1 à +60 000 ms, il doit correspondre à celui qui précède le changement.
- À 0 ms, l’un des deux suffit. L’ordre reste inconnu.

La réponse affiche les cinq correspondances les plus proches et signale tout dépassement de cette limite. À distance égale, la réception la plus récente puis l’UUID décroissant départagent les résultats. Chaque ligne donne l’UUID du changement, sa gravité, l’écart signé et les masques avant et après. Utiliser cet UUID avec `inspect` pour examiner le changement.

Les observations peuvent être incomplètes. Le rapprochement ne prouve ni l’identité de l’auteur, ni un lien causal, ni la conservation du rôle ou les droits effectifs du membre. Il ne déclenche aucune sanction. Avant utilisation réelle, reconstruire le module natif Guard avec le Gateway et enregistrer la commande mise à jour dans un environnement autorisé.

### Retrouver l’incident d’arrivée d’un bot

Pour une attribution classée `critical` ou `elevated`, `context-member` affiche aussi l’UUID de l’incident d’arrivée du bot lorsqu’il est disponible. Pour examiner cette arrivée, utiliser `/cdefensor-incidents operation:audit id:<UUID>`. L’incident peut porter le motif de franchissement du seuil d’arrivées si le bot a déclenché ce seuil.

Le serveur, le membre, la date d’arrivée à la milliseconde et la révision de politique doivent correspondre. Une nouvelle arrivée du même bot reste distincte. La fenêtre de 60 s ne concerne que les changements de permissions. Le lien vers l’incident peut apparaître sans changement de permissions et disparaît dès que l’arrivée atteint 24 h, même si l’attribution est encore visible. Son absence ne permet pas de conclure que le membre est humain. L’auteur éventuel de l’ajout du bot et celui de l’attribution du rôle peuvent être différents.
