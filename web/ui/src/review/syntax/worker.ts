/**
 * Colors code off the page's thread. It loads the runtime at start and a grammar when the first file needs it, from the folder
 * tools/syntax/build.mjs writes.
 */
import { Language, Parser } from "web-tree-sitter";
import { parserName, type GrammarName } from "./grammars";
import { SyntaxHighlighter, type GrammarSource } from "./highlighter";
import { lineColors } from "./layout";
import type { ColorAnswer, ColorRequest, SyntaxManifest } from "./protocol";

const scope = globalThis as unknown as { onmessage: (event: MessageEvent<ColorRequest>) => void; postMessage(message: ColorAnswer, transfer: Transferable[]): void };
const here = (name: string): URL => new URL(name, import.meta.url);

async function read(name: string): Promise<Response> {
  const response = await fetch(here(name));
  if (!response.ok) throw new Error(`${name}: ${response.status}`);
  return response;
}

const ready = (async () => {
  const manifest = await (await read("manifest.json")).json() as SyntaxManifest;
  await Parser.init({ locateFile: () => here("tree-sitter.wasm").href });
  const languages = new Map<string, Promise<Language>>();
  return new SyntaxHighlighter(async (grammar: GrammarName): Promise<GrammarSource | undefined> => {
    const parser = parserName(grammar);
    const [file, queries] = [manifest.parsers[parser], manifest.grammars[grammar]];
    if (!file || !queries) return undefined;
    let language = languages.get(parser);
    if (!language) languages.set(parser, (language = read(file).then(async (response) => Language.load(new Uint8Array(await response.arrayBuffer())))));
    return { language: await language, ...queries };
  });
})();

/** One after another: the highlighter is not reentrant, and the page sends the newest first. */
let last: Promise<unknown> = Promise.resolve();
scope.onmessage = ({ data }) => {
  last = last.then(async () => {
    let spans: Uint32Array = new Uint32Array();
    try {
      const highlighter = await ready;
      spans = await lineColors(data.lines, data.kinds, (text) => highlighter.highlight(text, data.language));
    } catch (error) {
      console.error("review: a file stays without colors", error);
    }
    scope.postMessage({ id: data.id, spans }, [spans.buffer]);
  });
};
