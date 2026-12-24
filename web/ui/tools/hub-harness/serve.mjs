#!/usr/bin/env node
/** `pnpm --dir web/ui run hub`: the Hub on fixture data, at the address it prints. */
import { serveHarness } from "../review-harness/browser.mjs";
import { buildHub } from "./build.mjs";

const site = await serveHarness(Number(process.env.PORT ?? 0), buildHub);
console.log(`${site.origin}/ lists the scenes. Ctrl+C stops it.`);
process.on("SIGINT", () => void site.close().then(() => process.exit(0)));
