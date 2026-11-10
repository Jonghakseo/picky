import { continueRender, delayRender, staticFile } from "remotion";
import { font } from "./design";

// Paperlogy's weights are separate files; studio/fonts.sh fetches them.
const weights = { 500: "5Medium", 600: "6SemiBold", 700: "7Bold", 800: "8ExtraBold" } as const;

let loading: Promise<void> | undefined;

/** Holds the render until every weight is ready, so no frame falls back to a system font. */
export function loadFonts(): void {
	if (loading) return;
	const handle = delayRender(font);
	loading = Promise.all(
		Object.entries(weights).map(([weight, name]) =>
			new FontFace(font, `url(${staticFile(`fonts/Paperlogy-${name}.woff2`)}) format("woff2")`, { weight }).load(),
		),
	)
		.then((faces) => {
			for (const face of faces) document.fonts.add(face);
			continueRender(handle);
		})
		.catch((error: unknown) => {
			throw new Error(`${font} failed to load. Run studio/fonts.sh. ${String(error)}`);
		});
}
