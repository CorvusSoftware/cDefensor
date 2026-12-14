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
