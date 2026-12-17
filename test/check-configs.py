"""Validate the repository's documented npm-backed MCP examples with PyYAML."""
import json
import re
from pathlib import Path

import yaml

package = json.loads(Path("package.json").read_text())["name"]
expected = ["-y", package]

def check(config):
    servers = config.get("mcpServers", config.get("servers", {}))
    if isinstance(servers, list):
        servers = {server["name"]: server for server in servers}
    server = servers["lookin-mcp"]
    assert server["command"] == "npx", server
    assert server["args"] == expected, server

for filename, count in {"README.md": 4, "TECHNICAL_REPORT.md": 3}.items():
    checked = 0
    for lang, block in re.findall(r"```(yaml|json)\s*\n(.*?)```", Path(filename).read_text(), re.S):
        if "npx" not in block or "lookin-mcp" not in block:
            continue
        check(yaml.safe_load(block) if lang == "yaml" else json.loads(block))
        checked += 1
    assert checked == count, (filename, checked)
check(json.loads(Path(".cursor/mcp.json").read_text()))
print("Verified 8 JSON/YAML MCP configurations")
