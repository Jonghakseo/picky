import { continueRender, delayRender } from "remotion";
import pretendard from "pretendard/dist/web/variable/woff2/PretendardVariable.woff2";
import { brand } from "./brand";

let loading: Promise<void> | undefined;

/** Holds the render until Pretendard is ready, so no frame falls back to a system font. */
export function loadFonts(): void {
	if (loading) return;
	const handle = delayRender("Pretendard");
	const face = new FontFace(brand.font, `url(${pretendard}) format("woff2")`, { weight: "45 920" });
	loading = face
		.load()
		.then((loaded) => {
			document.fonts.add(loaded);
			continueRender(handle);
		})
		.catch((error: unknown) => {
			throw new Error(`Pretendard failed to load: ${String(error)}`);
		});
}
