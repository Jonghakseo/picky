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
// Chrome for Testing renders one frame at a time here: with two or more tabs the feature films' checklist
// (a box with a backdrop filter) went missing for three to five frames about every third of a second.
// One tab was also the faster way (1 min 28 s against 2 min 32 s for a 30 fps draft).
if (chromeMode === "chrome-for-testing") Config.setConcurrency(1);
