// Suggests the other language on docs pages when the browser prefers it.
// It never redirects (only the landing page does, see Landing.astro) and stays
// hidden once the user has picked a language or closed it.
import { browserLang, counterpartPath, pageLang, rememberLang, rememberLanguageLinks, storedLang } from "./language.ts";

const COPY = {
	ko: { text: "이 페이지를 한국어로 볼 수 있어요.", action: "한국어로 보기", close: "닫기" },
	en: { text: "This page is available in English.", action: "View in English", close: "Close" },
} as const;

function watchStarlightPicker(): void {
	// Starlight's header language picker is a <select> whose values are URLs.
	const select = document.querySelector<HTMLSelectElement>("starlight-lang-select select");
	select?.addEventListener("change", () => {
		rememberLang(select.value.startsWith("/ko/") ? "ko" : "en");
	});
}

function showSuggestion(): void {
	const current = pageLang();
	const wanted = browserLang();
	if (!wanted || wanted === current || storedLang()) return;
	if (document.title.startsWith("404")) return;

	const copy = COPY[wanted];
	const banner = document.createElement("div");
	banner.className = "picky-lang-suggestion";
	banner.setAttribute("role", "region");
	banner.setAttribute("aria-label", copy.action);
	banner.lang = wanted;
	banner.innerHTML = `<span></span><a></a><button type="button"></button>`;
	const [text, link, close] = banner.children as unknown as [HTMLSpanElement, HTMLAnchorElement, HTMLButtonElement];
	text.textContent = copy.text;
	link.textContent = copy.action;
	link.href = counterpartPath(location.pathname, current) + location.search;
	link.addEventListener("click", () => rememberLang(wanted));
	close.textContent = "×";
	close.setAttribute("aria-label", copy.close);
	close.addEventListener("click", () => {
		rememberLang(current);
		banner.remove();
	});

	const style = document.createElement("style");
	style.textContent = `
		.picky-lang-suggestion {
			position: fixed; z-index: 1000; left: 50%; bottom: 1.25rem; transform: translateX(-50%);
			display: flex; align-items: center; gap: 0.75rem; max-width: calc(100vw - 2rem);
			padding: 0.6rem 0.6rem 0.6rem 1rem; border-radius: 999px;
			background: #1d1d1f; color: #f5f5f7; box-shadow: 0 8px 30px rgb(0 0 0 / 0.3);
			font: 0.875rem/1.3 -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", sans-serif;
		}
		.picky-lang-suggestion a {
			padding: 0.35rem 0.85rem; border-radius: 999px; background: #0a84ff; color: #fff;
			font-weight: 600; text-decoration: none; white-space: nowrap;
		}
		.picky-lang-suggestion button {
			width: 1.75rem; height: 1.75rem; border: 0; border-radius: 50%;
			background: transparent; color: #a1a1a6; font-size: 1.1rem; cursor: pointer;
		}
		.picky-lang-suggestion button:hover { color: #f5f5f7; }
		.picky-lang-suggestion :focus-visible { outline: 2px solid #0a84ff; outline-offset: 2px; }
	`;
	document.head.append(style);
	document.body.append(banner);
}

rememberLanguageLinks();
watchStarlightPicker();
showSuggestion();
