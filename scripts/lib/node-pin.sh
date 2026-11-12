#!/usr/bin/env bash
# engines.node in agentd/package.json is the single source for the Node version
# (the bundled runtime, the hooks' install hint, the Linux check's image).
#
# Source this file, then call `picky_pinned_node_version <path to agentd/package.json>`.
# It prints the value, or nothing when the file has no engines.node. It needs no
# Node, because the hooks call it to say which Node to install.

picky_pinned_node_version() {
  awk '
    /"engines"[[:space:]]*:/ { in_engines = 1; next }
    in_engines && /}/ { in_engines = 0 }
    in_engines && /"node"[[:space:]]*:/ {
      line = $0
      sub(/^[^"]*"node"[[:space:]]*:[[:space:]]*"/, "", line)
      sub(/".*/, "", line)
      print line
      exit
    }
  ' "$1"
}
