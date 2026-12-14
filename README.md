<div align="center">

<a href="https://github.com/CorvusSoftware">
  <img src="https://github.com/CorvusSoftware.png" alt="Logo de CorvusSoftware" width="112" height="112">
</a>

# cDefensor

**Un bot open source de sécurité défensive pour Discord.**

*Prévention · Détection · Audit · Récupération*

![TypeScript](https://img.shields.io/badge/TypeScript-5.9.3-3178C6?style=plastic&logo=typescript&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-1.100.1-DEA584?style=plastic&logo=rust&logoColor=white)
![Go](https://img.shields.io/badge/Go-1.26.12-00ADD8?style=plastic&logo=go&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.13.5-3572A5?style=plastic&logo=python&logoColor=white)
[![License AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-663399?style=plastic&logo=gnu&logoColor=white)](LICENSE)

[Vision](#pourquoi-cdefensor) · [Architecture](docs/ARCHITECTURE.md) · [Wiki](https://github.com/CorvusSoftware/cDefensor/wiki) · [Roadmap](ROADMAP.md) · [Contribuer](CONTRIBUTING.md)

</div>

---

## Pourquoi cDefensor ?

**cDefensor** est développé par [CorvusSoftware](https://github.com/CorvusSoftware) pour aider les responsables de serveurs Discord à prévenir les abus, détecter les incidents et organiser une réponse sûre et maîtrisée.

Le projet privilégie la séparation entre détection et action, les permissions minimales, la revue humaine, la traçabilité et la minimisation des données.

## Quatre axes de protection

| Axe | Objectif |
| --- | --- |
| **Prévention** | Contrôler les accès et limiter les abus de permissions. |
| **Détection** | Identifier les raids et les changements sensibles. |
| **Audit** | Documenter les incidents et faciliter leur examen. |
| **Récupération** | Préparer des actions correctives et des restaurations prudentes. |

Ces axes décrivent les objectifs du produit. La [feuille de route](ROADMAP.md) précise les fonctionnalités effectivement validées et les limites actuelles.

## Architecture

| Composant | Technologie | Responsabilité |
| --- | --- | --- |
| Gateway | TypeScript · Node.js | Intégration Discord, autorisation et orchestration |
| Guard | Rust | Détection locale et propositions de décisions |
| Recovery | Go | Intégrité, sauvegardes et plans de restauration |
| Stockage | SQL · SQLite | Persistance, migrations et audit |
| Intelligence | Python (facultatif) | Classification assistée, sans pouvoir de sanction |

Le Gateway est seul responsable des actions Discord. Les autres composants interviennent dans des limites explicites, détaillées dans l'[architecture de référence](docs/ARCHITECTURE.md).

## Démarrage

Consulter le [guide technique](docs/FOUNDATIONS.md) pour les prérequis, la compilation et les tests, ainsi que le [guide Gateway](docs/GATEWAY.md) pour la configuration.

> [!IMPORTANT]
> cDefensor est en développement. Il ne garantit pas une protection contre toutes les attaques et ne doit pas être utilisé en production sans validation adaptée.

## Documentation

| Sujet | Ressource |
| --- | --- |
| Documentation complète | [Wiki](https://github.com/CorvusSoftware/cDefensor/wiki) |
| Développement et tests | [Fondations](docs/FOUNDATIONS.md) |
| Architecture et sécurité | [Architecture](docs/ARCHITECTURE.md) · [Modèle de menace](docs/THREAT_MODEL.md) |
| Incidents et audit | [Incidents](docs/INCIDENTS.md) · [Restrictions](docs/RESTRICTIONS.md) · [Audit des rôles](docs/ROLE_AUDIT.md) |
| Évolution du projet | [Roadmap](ROADMAP.md) |

Le wiki est synchronisé automatiquement à partir de la documentation versionnée. Ce README reste une présentation stable du projet.

## Communauté et contributions

Les contributions sont les bienvenues via les [issues](https://github.com/CorvusSoftware/cDefensor/issues) et les [pull requests](https://github.com/CorvusSoftware/cDefensor/pulls).

Avant de contribuer, consulter le [guide de contribution](CONTRIBUTING.md), le [code de conduite](CODE_OF_CONDUCT.md) et les [règles d'ingénierie](AGENTS.md). Pour une question, voir l'[assistance](SUPPORT.md).

Toute vulnérabilité doit être signalée conformément à la [politique de sécurité](SECURITY.md), sans divulgation publique de détails sensibles.

## Licence

cDefensor est distribué sous la **GNU Affero General Public License v3.0 uniquement** ([AGPL-3.0-only](LICENSE)).

Les composants tiers restent soumis à leurs propres licences.

---

<div align="center">
  <sub>Développé en open source par <a href="https://github.com/CorvusSoftware">CorvusSoftware</a> · Sécurité · Fiabilité · Transparence</sub>
</div>
