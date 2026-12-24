#!/usr/bin/env node
/**
 * Colors files with the Mac's highlighter and with the web's, and compares every span.
 *
 *   swift build -c release --package-path web/ui/tools/syntax/oracle --scratch-path DIR
 *   node web/ui/tools/syntax/compare-mac.mjs --oracle DIR/release/oracle [--update] [file ...]
 *
 * Without files it takes the samples of web/ui/src/review/syntax/samples; `--update` writes the Mac's answers beside them.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { nodeHighlighter } from "./node-highlighter.mjs";

const { values, positionals } = parseArgs({ options: { oracle: { type: "string" }, update: { type: "boolean" } }, allowPositionals: true });
if (!values.oracle) throw new Error("--oracle <the built Swift program> is required");
const uiDir = join(dirname(fileURLToPath(import.meta.url)), "../..");
const samples = join(uiDir, "src/review/syntax/samples");

const { outputFiles } = await build({ stdin: { contents: 'export * from "./src/review/syntax/languages"; export * from "./src/review/syntax/spans";', resolveDir: uiDir }, bundle: true, format: "esm", write: false });
const { languageForPath, SYNTAX_TOKENS } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);

const files = positionals.length > 0
  ? positionals.map((file) => ({ file, language: languageForPath(file) })).filter(({ language }) => language)
  : readdirSync(samples).filter((name) => name.endsWith(".txt")).map((name) => ({ file: join(samples, name), language: name.slice(0, -4) }));
const highlighter = await nodeHighlighter();
const totals = new Map();
const recorded = {};
for (let start = 0; start < files.length; start += 50) {
  const batch = files.slice(start, start + 50);
  const answers = execFileSync(values.oracle, batch.map(({ file, language }) => `${language}=${file}`), { encoding: "utf8", maxBuffer: 1 << 30 }).trim().split("\n").map((line) => JSON.parse(line));
  for (const [index, { file, language }] of batch.entries()) {
    const text = readFileSync(file, "utf8");
    const mac = answers[index].spans.map(([at, length, token]) => `${at} ${length} ${token}`);
    await highlighter.highlight(text, language);
    const began = performance.now();
    const spans = await highlighter.highlight(text, language);
    const total = totals.get(language) ?? { files: 0, same: 0, lines: 0, spans: 0, missing: 0, extra: 0, macMs: 0, webMs: 0 };
    totals.set(language, total);
    total.webMs += performance.now() - began;
    total.macMs += answers[index].ms;
    const web = spans.map(([at, length, token]) => `${at} ${length} ${SYNTAX_TOKENS[token]}`);
    const [inMac, inWeb] = [new Set(mac), new Set(web)];
    const [missing, extra] = [mac.filter((span) => !inWeb.has(span)), web.filter((span) => !inMac.has(span))];
    total.files += 1;
    total.lines += text.split("\n").length;
    total.spans += mac.length;
    total.missing += missing.length;
    total.extra += extra.length;
    if (missing.length + extra.length === 0) total.same += 1;
    else for (const [side, list] of [["mac only", missing], ["web only", extra]]) for (const span of list.slice(0, 2)) console.log(`${file}: ${side} ${span} ${JSON.stringify(text.slice(Number(span.split(" ")[0])).slice(0, Math.min(40, Number(span.split(" ")[1]))))}`);
    recorded[basename(file, ".txt")] = answers[index].spans;
  }
}
if (values.update) writeFileSync(join(samples, "mac-colors.json"), `${JSON.stringify(recorded).replaceAll("]],", "]],\n")}\n`);
console.table(Object.fromEntries([...totals].map(([language, { macMs, webMs, ...total }]) => [language, { ...total, "Mac ms / 10k lines": Number((macMs / total.lines * 1e4).toFixed(1)), "web ms / 10k lines": Number((webMs / total.lines * 1e4).toFixed(1)) }])));
