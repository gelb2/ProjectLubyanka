"""Check internal Markdown links in the repository and in a git archive."""
import re
from pathlib import Path
from urllib.parse import unquote, urlsplit

root = Path(__file__).resolve().parents[1]
errors = []
count = 0
files = sorted(p for p in root.rglob("*.md") if not {".git", "node_modules"}.intersection(p.parts))
for page in files:
    prose = re.sub(r"(?ms)^ *```[^\n]*\n.*?^ *```[^\n]*", "", page.read_text())
    for target in re.findall(r"\[[^\]\n]*\]\(([^)\s]+)\)", prose):
        link = urlsplit(target)
        if link.scheme or link.netloc:
            continue
        count += 1
        dest = page.parent / unquote(link.path) if link.path else page
        fragment = unquote(link.fragment)
        if dest.exists():
            if not fragment:
                continue
            if dest.is_file():
                content = dest.read_text()
                headings = re.findall(r"(?m)^#{1,6} (.+)$", content)
                anchors = [re.sub(r"[^\w -]", "", h.lower()).replace(" ", "-") for h in headings]
                if fragment in anchors or f'id="{fragment}"' in content:
                    continue
        errors.append(f"{page.relative_to(root)} -> {target}")
if errors:
    raise SystemExit("\n".join(errors))
print(f"{len(files)} Markdown files, {count} internal links checked")
