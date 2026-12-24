"use strict";

/**
 * Keeps one Hub page's styles from reaching another page, and one part of web/ui from reaching another part.
 *
 * Every page of the web Hub draws into one document (web/ui/src/hub), so a rule in a page's style sheet reaches all of them.
 * Each page folder names its classes with one prefix of its own (`hm-` for Meetings, `st-` for Statistics). Two folders with one
 * prefix style each other's parts, and a rule that names no class with the folder's prefix (`.hb mark`, `[data-owner]`) styles
 * every page. Both passed each page's own checks and failed only once the pages were put together.
 */

const HUB = "web/ui/src/hub";
/**
 * Parts of web/ui that are drawn inside other documents: a HUD panel in the HUD page, its meeting list in the Hub. The same two
 * rules hold for them, and their prefix is theirs among the Hub's pages too (the HUD panels and the Plugins page both said `hp-`
 * and shared ten class names before one of them was renamed).
 */
const PARTS = ["web/ui/src/hud-panels", "web/ui/src/overlay", "web/ui/src/quick-input", "web/ui/src/review"];
/** The prefix of the parts every page builds on: hub.css and the folders below. */
const SHARED_PREFIX = "hb";
/** Folders of web/ui/src/hub that are not a page. Their rules may style anything. */
const SHARED_FOLDERS = new Set(["components", "markdown", "model", "shell"]);
/** At-rules whose block holds ordinary rules. The others (`@keyframes`, `@font-face`) style no element by a selector. */
const GROUPING_RULE = /^@(media|supports|container|layer|scope)\b/;

function stringEnd(text, start) {
  let i = start + 1;
  while (i < text.length && text[i] !== text[start]) i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

function splitTopLevel(text) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const ch of text) {
    if (ch === "(" || ch === "[") depth += 1;
    if (ch === ")" || ch === "]") depth -= 1;
    if (ch === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += ch;
  }
  return [...parts, current.trim()].filter(Boolean);
}

/** The selectors of a style sheet, one per comma. */
function cssSelectors(source) {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const selectors = [];
  let prelude = "";
  let i = 0;
  const skipBlock = () => {
    for (let depth = 1; i < text.length && depth > 0; ) {
      if (text[i] === '"' || text[i] === "'") i = stringEnd(text, i);
      else {
        if (text[i] === "{") depth += 1;
        if (text[i] === "}") depth -= 1;
        i += 1;
      }
    }
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const end = stringEnd(text, i);
      prelude += text.slice(i, end);
      i = end;
    } else if (ch === ";" || ch === "}") {
      prelude = "";
      i += 1;
    } else if (ch !== "{") {
      prelude += ch;
      i += 1;
    } else {
      i += 1;
      const head = prelude.trim();
      prelude = "";
      if (GROUPING_RULE.test(head)) continue;
      if (!head.startsWith("@")) selectors.push(...splitTopLevel(head));
      skipBlock();
    }
  }
  return selectors;
}

/** The prefix most of a folder's selectors name: the part of a class before its first hyphen. */
function ownPrefix(selectors) {
  const counts = new Map();
  for (const selector of selectors) {
    for (const prefix of new Set([...selector.matchAll(/\.([A-Za-z_][\w]*)-/g)].map((match) => match[1]))) counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
}

/** Whether a selector names a class of the prefix: `.hd-card`, the page's own `.hd`, or `[class*="hd-"]`. */
function namesPrefix(selector, prefix) {
  return new RegExp(`\\.${prefix}(?![\\w])|\\[class[*^]="${prefix}-`).test(selector);
}

/** What is wrong in the styles. `styles` maps a folder (a Hub page's or a part's, repo-relative) to the text of its style sheets. */
function hubStyleViolations(styles) {
  const violations = [];
  const owners = new Map();
  for (const [folder, sources] of [...styles].sort((a, b) => a[0].localeCompare(b[0]))) {
    const selectors = sources.flatMap(cssSelectors);
    const prefix = ownPrefix(selectors);
    if (!prefix) continue;
    if (prefix === SHARED_PREFIX) {
      violations.push(`${folder} names most of its classes ${SHARED_PREFIX}-, the prefix of the Hub's shared parts; give it a prefix of its own`);
      continue;
    }
    if (owners.has(prefix)) violations.push(`${folder} and ${owners.get(prefix)} both name their classes ${prefix}-; they can be drawn in one document, so one of them needs another prefix`);
    owners.set(prefix, folder);
    for (const selector of selectors) {
      if (!namesPrefix(selector, prefix)) violations.push(`${folder} has the rule "${selector}", which names no ${prefix}- class and so styles whatever shares its document; start it from one of its own elements (":where(.${prefix}-…) …" keeps its weight), or move it to hub.css if every Hub page needs it`);
    }
  }
  return violations;
}

function checkHubStyles(ctx) {
  const styles = new Map();
  const add = (folder, file) => styles.set(folder, [...(styles.get(folder) ?? []), ctx.fs.readFileSync(file, "utf8")]);
  for (const file of ctx.walk(HUB, (path) => path.endsWith(".css"))) {
    const [folder, ...rest] = ctx.rel(file).slice(HUB.length + 1).split("/");
    if (rest.length > 0 && !SHARED_FOLDERS.has(folder)) add(`${HUB}/${folder}`, file);
  }
  for (const part of PARTS) for (const file of ctx.walk(part, (path) => path.endsWith(".css"))) add(part, file);
  for (const violation of hubStyleViolations(styles)) ctx.addError(`${violation}.`);
}

function checkHubStylesFixtures(ctx) {
  const page = (folder, css) => new Map([[folder, [css]]]);
  const own = ".st-a { color: red } .st-b > .hb-row { margin: 0 } ";
  const blocked = [
    new Map([["meetings", [".hm-row { color: red } .hm-list { margin: 0 }"]], ["memory", [".hm-row { color: blue }"]]]),
    page("meetings", `.hm-a { } .hm-b { } .hb mark { color: red }`),
    page("statistics", `${own}[data-owner="main"] { color: red }`),
    page("statistics", `${own}.st-a, .hb-tone-tertiary { color: red }`),
    page("statistics", `${own}@media (min-width: 100px) { .hb { --x: 1 } }`),
    page("plugins", `.hp-a { } .hp-b { } :is(.hmem-toolbar, .hi-scope) .hb-picker-mark { margin: 0 }`),
    page("remote", `.hb-device { } .hb-row { } .hr-a { }`),
    page("dashboard", `.hd-a { } .hd-b { } .hdx > * { margin: 0 }`),
    new Map([["web/ui/src/hub/plugins", [".hp-row { } .hp-card { }"]], ["web/ui/src/hud-panels", [".hp-row { } .hp-toast { }"]]]),
    page("web/ui/src/hud-panels", `.pn-a { } .pn-b { } [data-look="hub"] button:active { opacity: 0.6 }`),
  ];
  const allowed = [
    new Map([["meetings", [".hm-row { color: red }"]], ["memory", [".hmem-row { color: blue }"]]]),
    page("statistics", `${own}:where(.st-panel) [data-owner="main"] { color: red }`),
    page("statistics", `${own}.hb [class*="st-"] { transition: none }`),
    page("dashboard", `.hd-a { } .hd-b { } .hd > * { margin: 0 } .hd strong { font-weight: 600 }`),
    page("statistics", `${own}/* .hb mark { } */ @keyframes st-spin { from { opacity: 0 } 50% { opacity: 1 } to { opacity: 0 } }`),
    page("statistics", `@import "../shared.css"; ${own}@media (prefers-reduced-motion: reduce) { .st-a::after { content: "{ .hb }"; } }`),
    page("statistics", `${own}@font-face { font-family: "X"; src: url(x.woff2) } .st-a:is([aria-current], [data-hover]) { color: red }`),
    page("vault", ""),
    new Map([["web/ui/src/hub/plugins", [".hp-row { } .hp-card { }"]], ["web/ui/src/hud-panels", [".pn-row { } :where(.pn)[data-look=\"hub\"] button:active { }"]]]),
  ];
  for (const fixture of blocked) if (hubStyleViolations(fixture).length === 0) ctx.addError(`Hub style self-test failed to block: ${JSON.stringify([...fixture])}`);
  for (const fixture of allowed) if (hubStyleViolations(fixture).length > 0) ctx.addError(`Hub style self-test incorrectly blocked: ${JSON.stringify([...fixture])} (${hubStyleViolations(fixture)[0]})`);
  const selectors = cssSelectors(`.a, .b:is(.c, .d) > e { x: "}"; } @media print { .f { } } @keyframes k { to { } } .g { }`);
  if (selectors.join("|") !== ".a|.b:is(.c, .d) > e|.f|.g") ctx.addError(`Hub style self-test read the selectors wrongly: ${selectors.join("|")}`);
}

module.exports = { checkHubStyles, checkHubStylesFixtures };
