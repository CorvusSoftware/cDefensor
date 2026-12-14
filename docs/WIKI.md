# Maintenance du wiki

Le README est une présentation stable. Les informations évolutives vivent dans les guides de `docs/`, les contrats et la feuille de route.

## Mettre à jour la documentation

Modifier les sources dans le dépôt, dans la même pull request que le changement concerné. Les pages du wiki sont des copies générées, non une seconde source de vérité. Les commandes et migrations sont recensées automatiquement depuis les définitions JSON et les fichiers SQL versionnés. Ce catalogue ne constitue pas un guide d'activation des commandes Discord.

La CI Wiki vérifie la génération en pull request et publie depuis `main` à chaque push, tous les jours à 03:17 UTC, ou sur demande via Actions. Les pages gérées (dont Home et _Sidebar) sont remplacées ; les pages hors de ce périmètre restent intactes. Pas de force-push ni de commit si le contenu est identique. Un échec est visible dans Actions.

## Première publication

1. Vérifier que le wiki GitHub est activé et créer sa première page Home si elle n'existe pas (GitHub exige une page initiale avant le clonage).
2. Fusionner le workflow et lancer Wiki depuis la branche main si nécessaire.
3. Vérifier les pages sur https://github.com/CorvusSoftware/cDefensor/wiki.
4. Si l'écriture avec GITHUB_TOKEN est refusée par GitHub ou l'organisation, configurer uniquement si nécessaire un secret Actions nommé WIKI_TOKEN avec un jeton autorisé à écrire dans ce wiki. Ne jamais le placer dans un fichier ni dans une commande publique.

## Contrôle local

Depuis la racine, avec Python 3 (bibliothèque standard uniquement) :

```sh
python3 tools/wiki/render.py /tmp/cdefensor-wiki-preview
```

Utiliser un dossier de prévisualisation dédié. Le générateur ne publie rien. Les textes explicatifs restent à maintenir par les développeurs : la CI ne prétend pas déduire le comportement du code ni valider une utilisation réelle de Discord.
