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
