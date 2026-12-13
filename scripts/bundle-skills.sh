#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dest=${1:?expected a fresh destination}
[[ ! -e "$dest" && ! -L "$dest" ]]
/bin/cp -Rc "$root/pi-skills" "$dest"
# Swift installs just one directory. Materialize only the known shared launcher.
for name in documents pdf presentations spreadsheets; do
  runner="$dest/picky-$name/run.py"
  unlink "$runner"
  /bin/cp "$root/scripts/office-run.py" "$runner"
done
