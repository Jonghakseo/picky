import { Config } from "@remotion/cli/config";

// PNG frames keep UI text sharp before the final encode; JPEG frames smear it.
Config.setVideoImageFormat("png");
Config.setOverwriteOutput(true);
Config.setConcurrency(6);
// The bundled headless shell can stop drawing frames (no requestAnimationFrame, so every render waits
// out "Waiting for root component to load"; seen 2026-11-28, README "Render"). Chrome for Testing in its
// new headless mode kept drawing: PICKY_FILM_CHROME_MODE=chrome-for-testing renders with it.
const chromeMode = process.env.PICKY_FILM_CHROME_MODE;
if (chromeMode === "chrome-for-testing" || chromeMode === "headless-shell") Config.setChromeMode(chromeMode);
