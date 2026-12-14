# Modèle de menace cDefensor

Statut : modèle M01. Les protections cibles ne sont pas déclarées actives avant leurs tests. P0 bloque la première version exploitable ; les contrôles spécifiques aux composants optionnels bloquent leur activation.

## Actifs et frontières de confiance

- Token Discord, autorisations, politiques et état d'exécution : Gateway uniquement.
- Configuration SQLite, intentions et audit : Gateway seul écrivain métier ; accès par guild_id.
- Guard N-API : code natif dans le processus Gateway, donc même frontière mémoire et privilèges OS. Sa sortie est une proposition, pas une autorisation. L'absence de token dans les paramètres ne protège pas contre un addon compromis.
- Recovery : exécutable local de confiance, entrée normalisée, environnement vide, taille et délai bornés. Ce n'est pas un sandbox OS. Un reçu SHA-256 vérifie les octets, pas l'identité de son auteur.
- Discord, messages, événements, interactions, données de snapshots et futures réponses IA : données non fiables. Les identifiants, timestamps et révisions valides ne prouvent pas l'autorisation.
- Dépôt, CI, dépendances, artefacts natifs et volume persistant : surface de chaîne d'approvisionnement ; aucun secret de production ne doit atteindre les tests ou builds publics.

## Menaces, contrôles et preuves attendues

| Menace | Contrôle obligatoire | Preuve / jalon |
|---|---|---|
| Compte ou administrateur compromis, flood ou nuke | Détection bornée, attribution fiable, hiérarchie, exemptions distinctes des corrections ; pas de sanction de masse | M03 à M06 : simulations, ambiguïté, compte trusted, limites Discord |
| Commande ou interaction forgée, rôle révoqué | Authentification Discord et autorisation fraîche côté Gateway, cible et serveur liés ; refus des droits insuffisants | M02/M09 : rejeu, cible externe, révocation, interaction expirée |
| Lecture ou mutation inter-serveur | Clés et requêtes tenant-scoped, contexte vérifié avant lecture et action ; aucun cache global par membre seul | M02/M03 : deux serveurs, mêmes utilisateurs, mauvais guild_id |
| Doublon, événement retardé, ordre variable, reconnexion | Identité stable, ordre par ressource, révisions et réconciliation ; voir contrats | M02/M03/M04 : resume, nouvelle session, doublon et édition tardive |
| Panne après intention ou après mutation Discord | Intention durable avant effet, état inconnu, vérification de l'effet, aucune répétition aveugle | M03 : injection de panne aux deux frontières, restart et retry |
| Autorisation ou stockage indisponible | Fail-closed pour actions sensibles ; état dégradé explicite ; pas de fallback permissif | M02/M03 : DB inaccessible, Discord 403/429/5xx, timeout |
| Entrées malformées, tailles excessives, Unicode ambigu | Validation stricte, bornes en octets, erreurs fixes, pas de données brutes dans les erreurs | M01 : tests de schéma, Guard et Recovery ; parité et fuzzing renforcés à M10 |
| CPU/mémoire/processus épuisés | Files, fenêtres, concurrence et délais bornés ; charge isolée par serveur, saturation visible | M02/M05/M07 : surcharge et arrêt ; benchmark M01 en référence |
| Addon natif ou exécutable compromis | Provenance, dépendances verrouillées et audit, artefacts de confiance et droits OS minimaux | M01/M10/M11 : revue chaîne de build, audit, intégrité des artefacts |
| Token bot ou hôte compromis | Révocation/rotation du token, arrêt du bot et restauration depuis source de confiance ; pas de token dans les workers | M11 : runbook et exercice en staging ; risque résiduel majeur |
| Archive malveillante ou restauration dangereuse | Validation avant écriture, tailles/décompression bornées, refus des chemins et liens dangereux, plan additif prévisualisé et autorisé | M07 : traversée de chemin, collision, ressource managed, état divergent |
| Panne ou perte du volume SQLite | Transactions, intégrité, snapshot cohérent, sauvegarde et restauration testées | M02/M07/M11 : copie cohérente, migrations, reprise et objectifs RPO/RTO |
| Fuite de contenu, secrets ou données personnelles | Logs minimisés, erreurs structurées, rétention/purge, fixtures synthétiques, accès autorisé | M03/M09/M11 : redaction, accès, purge et contrôle secrets |
| URL externe malveillante ou fournisseur indisponible | Pas de requête arbitraire, limites, politique de destinations si réseau nécessaire, dégradation explicite | M04/M13/M14 : SSRF, timeout, circuit breaker |
| IA non fiable, injection dans les données, exfiltration | IA désactivée par défaut, données minimisées, sortie traitée comme non fiable, aucune décision d'autorité | M13 : réponses invalides, indisponibilité, sortie incitant à une mutation |
| Dépendance ou workflow compromis | Actions épinglées, CI lecture seule, lockfiles, audit et revue avant mise à niveau, aucun secret en PR | M01/M11 : contrôle des dépendances et secrets, build reproductible |

## Risques résiduels et critères de mise en service

Les événements et quotas Discord ne garantissent pas la prévention d'une mutation ; certains effets sont irréversibles, invisibles au bot ou impossibles à restaurer. Le bot ne peut pas protéger un serveur contre son propre token compromis, ni contre des rôles au-dessus de lui. La protection locale reste indépendante de l'IA et de l'interface web.

Aucun des prototypes M01 n'autorise une mutation Discord. Leur validation et leurs limites locales ne prouvent pas l'isolement OS, l'autorisation, la résistance à une charge concurrente, la reprise après crash ou une sauvegarde exploitable. Le Gateway transmet au Guard un objet normalisé sérialisé ; le contrat plat refuse aussi les clés JSON de premier niveau dupliquées. Les futurs contrats imbriqués devront étendre ces garanties. La parité de Recovery est vérifiée par comparaison différentielle sur les cas de référence et les limites ; la couverture exhaustive, le fuzzing et la revue indépendante restent à approfondir avant activation métier.

Avant activation de chaque composant, démontrer les contrôles de sa ligne de menace et conserver un échec visible si un contrôle obligatoire manque. Les limites opérationnelles ne sont pas des garanties de capacité ; les mesurer sur l'environnement cible avant de fixer un SLO.

## Contrôles de chaîne d'approvisionnement (M01)

La CI de fondations exécute Gitleaks 8.30.1 sur l'arbre de travail neuf avant installation des dépendances, avec redaction complète des résultats. OSV-Scanner 2.7.1 contrôle explicitement package-lock.json, Cargo.lock, requirements.txt et go.mod ; l'analyse d'accessibilité Go est désactivée pour ce contrôle conservateur par version. Les binaires Linux x64 des deux outils sont téléchargés depuis leurs releases officielles et vérifiés par SHA-256 avant exécution. Aucun token de production, aucun droit d'écriture GitHub, aucune exclusion de vulnérabilité ou de secret et aucun continue-on-error. Un téléchargement, contrôle ou scan en échec bloque la CI.

Limites : Gitleaks couvre le contenu du commit testé, pas tout l'historique Git. OSV couvre les avis connus des écosystèmes pris en charge ; il ne constitue pas un audit de code, de provenance complète, des runtimes Node/Python/Rust ou de l'image de déploiement. OSV-Scanner 2.7.1 extrait stdlib depuis go.mod mais l'exclut par défaut, car la directive go indique normalement une version minimale. Ici, setup-go épingle exactement cette version et la configuration ScanGoModVersion = true active son audit. La CI exige toujours un rapport JSON incluant les quatre écosystèmes et stdlib à la version réellement exécutée. Le contrôle a bloqué la PR #9 avant activation explicite. Après activation, OSV a identifié sept avis Go stdlib affectant 1.26.9 (GO-2026-6809, GO-2026-6859, GO-2026-7037, GO-2026-7039, GO-2026-7049, GO-2026-7051, GO-2026-7052). La toolchain passe à 1.26.12, version corrective commune disponible ; revalidation CI requise, sans exception d'audit. Les secrets ne doivent jamais être reproduits dans un rapport de correction ; si une fuite réelle est découverte, révoquer d'abord la capacité concernée. L'analyse de l'image finale et les mises à jour de sécurité restent à M11/M15.

## Reprise des mutations de timeout (M03)

Le journal d'action conserve unknown avant la requête et indépendamment de la rétention de l'incident. La liste propriétaire bornée rend récupérable un UUID perdu lors d'un crash ou d'un échec de réponse. Les tests de processus tué avant/après un effet simulé et de réconciliation sans écriture visent le risque de double mutation. Ils ne valident pas la durabilité du matériel ni le comportement réseau Discord réel. Le PATCH initial n'est pas conditionnel ; un changement admin entre lecture et effet reste un risque résiduel. Ne pas activer sans validation sur environnement autorisé.

## Reprise des restrictions de salon (M03)

Les intentions d'application et de libération sont persistées avant leur mutation, sans rejeu automatique. La relecture des adhésions et rôles réduit la fenêtre de concurrence ; le contrôle des exemptions avant sanction ne bloque pas une libération corrective. Quatre scénarios de processus tué avant/après effet simulé vérifient la reprise sur SQLite et l'absence de nouvelle mutation. Le journal des acteurs et dates est accessible uniquement au propriétaire et ne prouve pas l'attribution d'une modification administrative concurrente. Le risque de course sans CAS, d'effet réseau tardif et de panne matérielle reste ouvert. Aucune activation réelle sans validation autorisée et procédure de récupération manuelle.
