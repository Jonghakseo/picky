/**
 * Which fonts draw a page's text, asked of Chrome itself.
 *
 *   PICKY_FONT_AUDIT=/tmp/fonts.jsonl node web/ui/tools/check-all.mjs     (or any check that opens a tab)
 *   node web/ui/tools/font-audit.mjs /tmp/fonts.jsonl                     sums the lines
 *
 * With the variable set, every check tab writes one line for each document it leaves: the text that a font of the system drew,
 * the fields that ask for one, and the fields whose width follows their `size`. The desktop pages bring Pretendard and D2Coding so that Windows draws the letters the Mac does.
 * Text that falls to a system font looks right in Chrome on a Mac, where that font is the one the Mac app uses, and wrong on
 * Windows, so only this question finds it on a Mac.
 */
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MARK = `(() => {
  const describe = (element) => {
    const part = (node) => node.tagName.toLowerCase() + (node.id ? "#" + node.id : "") + [...node.classList].slice(0, 3).map((name) => "." + name).join("");
    const parent = element.parentElement;
    return (parent && parent !== document.body ? part(parent) + " > " : "") + part(element);
  };
  const isVisible = (element) => {
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && element.getClientRects().length > 0;
  };
  const root = document.body;
  if (!root || !/^https?:/.test(location.href)) return null;
  const marked = [];
  const seen = new Set();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const text = walker.currentNode;
    const element = text.parentElement;
    if (!text.data.trim() || !element || seen.has(element) || element.closest("script, style, noscript") || !isVisible(element)) continue;
    seen.add(element);
    element.setAttribute("data-font-audit", String(marked.length));
    marked.push({ where: describe(element), sample: text.data.trim().slice(0, 40), css: getComputedStyle(element).fontFamily });
  }
  // What a field shows is no text node; its style says which font it asks for.
  // A field that is as wide as its \`size\` says takes its width from the font's average letter, which Chrome reads differently on
  // Windows and on a Mac: the same page is then laid out differently there (seen as a 222 px search field where the Mac has 200).
  const widthBy = (element, name, value) => {
    const had = element.getAttribute(name);
    element.setAttribute(name, value);
    const width = element.getBoundingClientRect().width;
    if (had === null) element.removeAttribute(name); else element.setAttribute(name, had);
    return width;
  };
  const fields = [...root.querySelectorAll("input, textarea, select")].filter(isVisible).map((element) => {
    const name = element.tagName === "TEXTAREA" ? "cols" : element.tagName === "INPUT" && !["checkbox", "radio", "range", "file", "color", "button", "submit"].includes(element.type) ? "size" : undefined;
    const widths = name ? [widthBy(element, name, "1"), widthBy(element, name, "60")] : [0, 0];
    return { where: describe(element), sample: String(element.value || element.placeholder || "").slice(0, 40), css: getComputedStyle(element).fontFamily, followsItsSize: Math.abs(widths[0] - widths[1]) > 0.5 };
  });
  return { url: location.pathname + location.search, marked, fields };
})()`;
const UNMARK = `document.querySelectorAll("[data-font-audit]").forEach((element) => element.removeAttribute("data-font-audit"))`;

/** The system's fonts in the document a tab shows now: `{ url, text: [{ family, glyphs, where, sample, css }], fields }`, or undefined for no page. */
export async function fontsOfDocument({ send, evaluate }) {
  const found = await evaluate(MARK);
  if (!found) return undefined;
  try {
    await send("DOM.enable");
    await send("CSS.enable");
    const { root } = await send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-font-audit]" });
    const text = [];
    let gone = 0;
    for (const nodeId of nodeIds) {
      try {
        const { attributes } = await send("DOM.getAttributes", { nodeId });
        const element = found.marked[Number(attributes[attributes.indexOf("data-font-audit") + 1])];
        const { fonts } = await send("CSS.getPlatformFontsForNode", { nodeId });
        for (const font of fonts) if (!font.isCustomFont) text.push({ family: font.familyName, glyphs: font.glyphCount, ...element });
      } catch {
        // The page drew that part again meanwhile.
        gone += 1;
      }
    }
    return { url: found.url, elements: found.marked.length, gone, text, fields: found.fields };
  } finally {
    await evaluate(UNMARK).catch(() => {});
  }
}

/** A tab that writes a line to `file` for every document it leaves. Nothing a check reads changes: the marks are taken off again. */
export function withFontAudit(tab, file) {
  const note = async () => {
    try {
      const fonts = await fontsOfDocument(tab);
      if (fonts) appendFileSync(file, `${JSON.stringify({ script: process.argv[1], ...fonts })}\n`);
    } catch (error) {
      appendFileSync(file, `${JSON.stringify({ script: process.argv[1], error: String(error?.message ?? error) })}\n`);
    }
  };
  return {
    ...tab,
    async send(method, params) {
      if (method === "Page.navigate") await note();
      return tab.send(method, params);
    },
    async close() {
      await note();
      return tab.close();
    },
  };
}

/** Fonts a page may fall to without a letter looking different: the emoji of the system, which no page brings. */
const EMOJI = /emoji/i;
/** Families a field may ask for first. */
const BROUGHT = /^"?(Pretendard|D2Coding)/;

function report(file) {
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const documents = lines.filter((line) => !line.error);
  const places = new Map();
  const add = (kind, script, family, where, sample, css) => {
    const key = `${kind}\t${script}\t${family}\t${where}`;
    const place = places.get(key) ?? { kind, script, family, where, count: 0, samples: new Set(), css };
    place.count += 1;
    if (place.samples.size < 3) place.samples.add(sample);
    places.set(key, place);
  };
  for (const { script, text, fields } of documents) {
    const name = script.replace(/^.*[/\\]web[/\\]/, "web/");
    for (const { family, where, sample, css } of text) add(EMOJI.test(family) ? "emoji" : "text", name, family, where, sample, css);
    for (const { where, sample, css, followsItsSize } of fields) {
      if (!BROUGHT.test(css)) add("field", name, css.split(",")[0], where, sample, css);
      if (followsItsSize) add("width", name, "as wide as its size attribute says", where, sample, css);
    }
  }
  const sorted = [...places.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.script.localeCompare(b.script) || b.count - a.count);
  console.log(`${documents.length} documents, ${documents.reduce((sum, { elements }) => sum + elements, 0)} elements with text (${documents.reduce((sum, { gone }) => sum + gone, 0)} redrawn before they were read), ${lines.length - documents.length} documents not read`);
  for (const kind of ["text", "field", "width", "emoji"]) {
    const of = sorted.filter((place) => place.kind === kind);
    console.log(`\n${kind}: ${of.length} places`);
    for (const { script, family, where, count, samples, css } of of) console.log(`  ${script}  ${family}  ${where}  x${count}  ${JSON.stringify([...samples])}  css: ${css.slice(0, 80)}`);
  }
  return sorted.filter(({ kind }) => kind !== "emoji").length;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) process.exit(report(process.argv[2] ?? "") > 0 ? 1 : 0);
