"""Render public, versioned documentation into a dedicated wiki preview."""
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[2]
REPO = "https://github.com/CorvusSoftware/cDefensor"
MARKER = "<!-- Generated from cDefensor; edit the repository sources. -->\n\n"
PAGES = [
    ("Fondations", "docs/FOUNDATIONS.md", "Compilation, tests et benchmarks"),
    ("Gateway", "docs/GATEWAY.md", "Configuration, stockage et accès"),
    ("Incidents", "docs/INCIDENTS.md", "Observation, incidents et timeouts"),
    ("Restrictions", "docs/RESTRICTIONS.md", "Restrictions manuelles et reprise"),
    ("Audit-des-roles", "docs/ROLE_AUDIT.md", "Rôles et permissions"),
    ("Architecture", "docs/ARCHITECTURE.md", "Architecture cible"),
    ("Securite", "docs/THREAT_MODEL.md", "Modèle de menace et limites"),
    ("Contrats", "contracts/README.md", "Contrats versionnés"),
    ("Roadmap", "ROADMAP.md", "Périmètre et état des jalons"),
    ("Maintenance", "docs/WIKI.md", "Maintenance du wiki"),
    ("Contribution", "CONTRIBUTING.md", "Contribuer au projet"),
    ("Code-de-conduite", "CODE_OF_CONDUCT.md", "Code de conduite"),
    ("Signalement-de-securite", "SECURITY.md", "Signaler une vulnérabilité"),
    ("Assistance", "SUPPORT.md", "Assistance"),
]


def render(output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    links = {ROOT / path: name for name, path, _ in PAGES}

    def write(name: str, content: str) -> None:
        text = MARKER + content.rstrip() + "\n"
        if chr(0x2014) in text:
            raise ValueError(f"Forbidden typography in {name}")
        (output / f"{name}.md").write_text(text, encoding="utf-8")

    def rewrite_links(text: str, source: Path) -> str:
        # The source guides use ordinary Markdown links with relative paths.
        def replace(match: re.Match) -> str:
            target = match.group(1)
            if target.startswith(("#", "/")) or ":" in target:
                return match.group(0)
            path, sep, fragment = target.partition("#")
            resolved = (source.parent / path).resolve()
            if not resolved.is_relative_to(ROOT):
                raise ValueError(f"Link outside repository: {source}: {target}")
            if not resolved.exists():
                raise ValueError(f"Missing link: {source}: {target}")
            if resolved in links:
                url = f"{REPO}/wiki/{links[resolved]}"
            else:
                kind = "tree" if resolved.is_dir() else "blob"
                url = f"{REPO}/{kind}/main/{quote(resolved.relative_to(ROOT).as_posix())}"
            return "](" + url + sep + fragment + ")"

        return re.sub(r"\]\(([^\s()]+)\)", replace, text)

    navigation = [
        f"- [{description}]({REPO}/wiki/{name})"
        for name, _, description in PAGES
    ]
    navigation.append(f"- [Catalogue technique]({REPO}/wiki/Catalogue)")
    write("Home", "# cDefensor - Documentation\n\n"
          "Bot de sécurité défensive Discord. Projet en développement ; "
          "consulter les limites avant toute utilisation réelle.\n\n"
          + "\n".join(navigation) + f"\n\n[Code source]({REPO})")
    write("_Sidebar", f"[Accueil]({REPO}/wiki)\n\n" + "\n".join(navigation))

    for name, path, _ in PAGES:
        source = ROOT / path
        write(name, rewrite_links(source.read_text(encoding="utf-8"), source))

    command_dir = ROOT / "apps/gateway/src/commands"
    commands = sorted(command_dir.glob("cdefensor-*.json"))
    migrations = sorted((ROOT / "database/migrations").glob("*.sql"))
    schemas = sorted((ROOT / "contracts").rglob("*.schema.json"))
    if not commands or not migrations or not schemas:
        raise ValueError("Incomplete source inventory")
    lines = ["# Catalogue technique", "",
             "Inventaire des fichiers présents. Une définition de commande ne signifie "
             "pas qu'elle est enregistrée ou autorisée sur Discord.", "",
             "## Commandes Discord", ""]
    for path in commands:
        data = json.loads(path.read_text(encoding="utf-8"))
        url = f"{REPO}/blob/main/{quote(path.relative_to(ROOT).as_posix())}"
        lines.append(f"- [/{data['name']}]({url}) : {data['description']}")
    for title, paths in (("Migrations SQLite", migrations), ("Schémas JSON", schemas)):
        lines.extend(["", f"## {title}", ""])
        for path in paths:
            relative = quote(path.relative_to(ROOT).as_posix())
            lines.append(f"- [{path.name}]({REPO}/blob/main/{relative})")
    write("Catalogue", "\n".join(lines))


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 tools/wiki/render.py OUTPUT_DIRECTORY")
    render(Path(sys.argv[1]))
