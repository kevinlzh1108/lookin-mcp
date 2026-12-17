#!/bin/bash
# Run on a Mac after starting the Debug app (simulator or USB forwarding).
set -euo pipefail
port="${LOOKIN_PORT:-56780}"
base_url="http://127.0.0.1:${port}"

curl --fail --silent --show-error --max-time 5 "${base_url}/appInfo" |
  python3 -c 'import json, sys; data=json.load(sys.stdin); assert data.get("sessionId"), data; print("Bridge session available")'

curl --fail --silent --show-error --max-time 5 "${base_url}/hierarchy?maxDepth=3&maxNodes=20&skipSystem=true" |
  python3 -c 'import json, sys; data=json.load(sys.stdin); nodes=data["windows"]; count=0
while nodes:
    node=nodes.pop()
    assert node.get("addr"), node
    nodes.extend(node.get("subs", []))
    count+=1
assert 0 < count <= 20, count
print(f"View hierarchy returned {count} nodes within budget")'
