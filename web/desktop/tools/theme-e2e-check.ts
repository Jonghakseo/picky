#!/usr/bin/env tsx
/** `picky ui-theme-*` as an agent runs it, over a real Host that keeps the settings, to the HUD and the Hub as they ship. */
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PageServer } from "../../client-core/src/bridge/page-server";
import { ClientCore } from "../../client-core/src/client-core";
import { themePalette, type ThemeDocument } from "../../ui/src/desktop/theme";
import { themableTokens } from "../../ui/src/desktop/theme-tokens";
import { buildDesktop } from "../build.mjs";
import { driver, openCheckTab } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";
import { coreClient, startMockHost } from "./mock-host";

const folder = await mkdtemp(join(tmpdir(), "picky-theme-e2e-"));
const pageRoot = join(folder, "pages");
const host = await startMockHost({ ownsSettings: true });
const core = new ClientCore({ supportDir: host.supportDir, seedHostStores: true, systemLanguages: () => ["en"] });
const server = new PageServer(core, pageRoot);
const agentd = fileURLToPath(new URL("../../../agentd/", import.meta.url));

function picky(...args: string[]): Promise<{ code: number; text: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, ["--import", "tsx", join(agentd, "src/cli.ts"), ...args], { cwd: agentd, env: { ...process.env, PICKY_APP_SUPPORT_DIR: host.supportDir, PICKY_CLI_CONTEXT: "", PI_SESSION_ID: "", PICKY_TASK_WORKER: "" }, encoding: "utf8" },
      (error, stdout, stderr) => resolve({ code: typeof error?.code === "number" ? error.code : error ? 1 : 0, text: stdout + stderr }));
  });
}
async function openPage(page: Page, name: "" | "hub.html"): Promise<void> {
  await page.size(1100, 760);
  await page.open(server.issueLink()).catch(() => {});
  await page.until("the tab is signed in", "sessionStorage.length > 0 && location.pathname === '/'", 30_000);
  if (name) await page.open(`${await page.evaluate("location.origin")}/${name}`);
  await page.until("the window is there", name ? "document.querySelector('.hb') && !document.querySelector('#hub-connection')" : "document.querySelector('.hud[data-ready]')", 30_000);
  await page.evaluate("globalThis.__loadedOnce = true");
}
/** Every themable color as the page computes it, in the palette's own form. */
const colors = (page: Page): Promise<Record<string, string>> => page.evaluate(`(() => {
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const style = getComputedStyle(document.documentElement);
  return Object.fromEntries(Object.entries(${JSON.stringify(Object.fromEntries(Object.entries(themableTokens).map(([key, { variable }]) => [key, variable])))}).map(([key, variable]) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = style.getPropertyValue(variable).trim();
    // As the canvas keeps the color, before it is painted.
    return [key, canvas.fillStyle];
  }));
})()`);
/** The palette as a canvas writes colors, with opacity in steps of 1/255 as both sides round it. */
const rounded = (color: string): string => {
  const parts = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
  const hex = (value: number): string => value.toString(16).padStart(2, "0").toUpperCase();
  return parts ? `#${[1, 2, 3].map((at) => hex(Number(parts[at]))).join("")}${hex(Math.round(Number(parts[4]) * 255))}` : `${color.toUpperCase()}FF`;
};
async function showsPalette(page: Page, theme: ThemeDocument | null, appearance: "light" | "dark", what: string): Promise<void> {
  const wanted = themePalette(theme, appearance);
  await page.until(`${what}: the accent`, `getComputedStyle(document.documentElement).getPropertyValue("--ds-color-accent").trim().toUpperCase() === ${JSON.stringify(wanted.accent!.slice(0, 7))}`);
  same(Object.fromEntries(Object.entries(await colors(page)).map(([key, color]) => [key, rounded(color)])), wanted, what);
  same(await page.evaluate("globalThis.__loadedOnce"), true, `${what}: the page was not loaded again`);
}

// The theme of the skill that ships with Picky.
const PAPER: ThemeDocument & { images?: Record<string, unknown> } = {
  name: "Paper",
  colors: {
    background: { light: "#F4EEDC", dark: "#14110D" }, surface1: { light: "#FDF6E3", dark: "#1F1B16" }, accent: "#B45309", accentHover: "#92400E",
    accentText: { light: "#92400E", dark: "#F6AD55" }, accentSubtle: { light: "#B4530930", dark: "#F6AD5524" }, "hub.canvas": { light: "#FBF3DF", dark: "#14110D" },
  },
};
const themeFile = join(folder, "theme.json");
const tabs: Page[] = [];

try {
  await buildDesktop({ outDir: pageRoot });
  await server.start();
  core.start();
  const { page: client } = await coreClient(core);
  await runChecks("theme, end to end", [
    ["a theme from the command line repaints the dock and the Hub at once, and the answer says what changed", async (hud) => {
      // parity: P26-002, P26-008, P26-013, P20-063
      const hub = driver(await openCheckTab());
      tabs.push(hub);
      await openPage(hud, "");
      await openPage(hub, "hub.html");
      await writeFile(join(folder, "cat.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="8"><rect width="16" height="8" fill="#ff0000"/></svg>');
      await writeFile(themeFile, JSON.stringify({ ...PAPER, images: { "logo.hub": { file: "./cat.svg", rendering: "original" } } }));
      const applied = await picky("ui-theme-apply", themeFile);
      same([applied.code, applied.text.split("\n")[0], applied.text.split("\n").at(-2)], [0, 'Applied "Paper": 7 of 105 colors and 1 of 12 images changed. Picky saved it and is redrawing its open windows; no restart needed.', "Undo: picky ui-theme-reset"]);
      for (const [page, what] of [[hud, "the dock"], [hub, "the Hub"]] as const) await showsPalette(page, PAPER, "dark", what);
      await hub.until("the wordmark is the theme's, loaded from Picky's copy", "document.querySelector('.hb-logo img')?.naturalWidth === 512");
      ok(/^\/theme-images\/[0-9a-f]{64}\.png$/.test(await hub.evaluate("document.querySelector('.hb-logo img').getAttribute('src')")), "served by this Picky");
      await rm(join(folder, "cat.svg"));
    }],
    ["light and dark are the theme's two halves, in every window", async (hud) => {
      // parity: P19-057, P19-059, P26-001
      const hub = tabs[0]!;
      // A window that opens now has the theme in its first drawing.
      await openPage(hud, "");
      await showsPalette(hud, PAPER, "dark", "a new window");
      same((await picky("settings-set", "appearance", "light")).code, 0);
      for (const page of [hud, hub]) {
        await page.until("light", "document.documentElement.dataset.theme === 'light'");
        await showsPalette(page, PAPER, "light", "in light");
      }
      same((await picky("settings-set", "text.size", "120")).code, 0);
      for (const page of [hud, hub]) await page.until("larger text", "getComputedStyle(document.documentElement).getPropertyValue('--hud-font-scale') === '1.2'");
    }],
    ["what `ui-theme-show` prints can be applied again; a theme with mistakes changes nothing; a reset brings Picky's look back", async (hud) => {
      // parity: P26-005, P26-007, P26-011
      const hub = tabs[0]!;
      await openPage(hud, "");
      const shown = JSON.parse((await picky("ui-theme-show", "--json")).text) as { theme: unknown };
      await writeFile(themeFile, JSON.stringify(shown.theme));
      ok((await picky("ui-theme-apply", themeFile)).text.startsWith('Applied "Paper": 7 of 105 colors and 1 of 12 images changed.'), "it is applied again");
      await writeFile(themeFile, JSON.stringify({ colors: { sufrace1: "#000000" } }));
      const refused = await picky("ui-theme-apply", themeFile);
      ok(refused.code !== 0 && refused.text.includes("The theme was not applied.\ncolors.sufrace1: Unknown color. Did you mean surface1?"), refused.text);
      for (const page of [hud, hub]) await showsPalette(page, PAPER, "light", "after a refusal");
      same((await picky("ui-theme-reset")).code, 0);
      for (const page of [hud, hub]) await showsPalette(page, null, "light", "after a reset");
      await hub.until("Picky's own wordmark", "document.querySelector('.hb-logo img')?.src.startsWith('data:')");
      same(await readdir(join(host.supportDir, "ThemeImages")), []);
      ok(!("uiTheme" in JSON.parse(await readFile(join(host.supportDir, "Settings/settings.json"), "utf8"))), "no theme is stored");
    }],
  ]);
  client.close();
} finally {
  for (const tab of tabs) await tab.close();
  await server.stop();
  await core.stop();
  await host.stop();
  await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
