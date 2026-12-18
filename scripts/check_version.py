import json
import sys
import tomllib
from pathlib import Path

version = tomllib.loads(Path("pyproject.toml").read_text())["project"]["version"]
web_version = json.loads(Path("web/package.json").read_text())["version"]
if version != web_version:
    sys.exit(
        f"Version mismatch: pyproject.toml={version}, web/package.json={web_version}"
    )

if len(sys.argv) > 1 and sys.argv[1] != f"v{version}":
    sys.exit(f"Expected release tag v{version}, got {sys.argv[1]}")
