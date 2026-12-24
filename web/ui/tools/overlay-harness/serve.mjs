#!/usr/bin/env node
/** `pnpm --dir web/ui run overlay`: what Picky draws on the screen, in every state, at the address it prints. */
import { serveHarness } from "./build.mjs";

const site = await serveHarness(Number(process.env.PORT ?? 0));
console.log(`${site.origin}/ lists the scenes. Ctrl+C stops it.`);
process.on("SIGINT", () => void site.close().then(() => process.exit(0)));
