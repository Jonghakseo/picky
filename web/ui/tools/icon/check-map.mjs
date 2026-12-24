#!/usr/bin/env node
// Fails when the macOS app shows an icon that web/ui/icon/map.json does not map, so the Windows client cannot fall
// behind it silently. Needs no Xcode and no installed packages.
// Usage: node web/ui/tools/icon/check-map.mjs

import { fileURLToPath } from "node:url";

import { readMap, scanMacApp } from "./scan-symbols.mjs";

/** What the map lacks for a scan, and what it holds that Swift no longer uses. */
export function compareWithMap({ symbols, assets }, map) {
  const missing = [
    ...Object.entries(symbols).filter(([name]) => !Object.hasOwn(map.symbols, name)).map(([name, uses]) => ({ kind: "symbol", name, where: `${uses[0].file}:${uses[0].line}` })),
    ...Object.entries(assets).filter(([name]) => !Object.hasOwn(map.assets, name)).map(([name]) => ({ kind: "asset", name, where: `Picky/Assets.xcassets/${name}.imageset` })),
  ];
  const unused = [
    ...Object.keys(map.symbols).filter((name) => !Object.hasOwn(symbols, name)),
    ...Object.keys(map.assets).filter((name) => !Object.hasOwn(assets, name)),
  ];
  return { missing, unused };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const map = readMap();
  const { missing, unused } = compareWithMap(scanMacApp(map), map);
  if (missing.length > 0) {
    console.error(`❌ ${missing.length} icon(s) of the Mac app have no Windows counterpart in web/ui/icon/map.json:`);
    for (const { kind, name, where } of missing) console.error(`  - ${kind} "${name}" (${where})`);
    console.error("Add each to `symbols` or `assets` (web/ui/icon/README.md), then run: node web/ui/tools/icon/build-icons.mjs");
    console.error("A string that is not an icon goes to `notSymbols` with what it is.");
    process.exit(1);
  }
  // Not an error: removing an icon on the Mac must not need a change on the web side.
  if (unused.length > 0) console.log(`ℹ️ mapped but no longer used by the Mac app: ${unused.join(", ")}`);
  console.log(`✅ web/ui/icon/map.json covers every icon of the Mac app (${Object.keys(map.symbols).length} symbols, ${Object.keys(map.assets).length} assets)`);
}
