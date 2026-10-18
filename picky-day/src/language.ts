// Shared language preference for picky.day. Pages exist at /path (English) and
// /ko/path (Korean). The user's explicit choice is remembered in localStorage
// so neither the landing-page redirect nor the suggestion banner overrides it.
export type SiteLang = "en" | "ko";

export const LANGUAGE_STORAGE_KEY = "picky-day:language";

/**
 * Referrer saved by the landing-page redirect (`/` -> `/ko/`). The redirect
 * makes picky.day itself the referrer of `/ko/`, which would turn search and
 * external visits into internal ones; analytics.ts restores the original.
 */
export const REDIRECT_REFERRER_KEY = "picky-day:redirect-referrer";

export function pageLang(): SiteLang {
	return document.documentElement.lang.toLowerCase().startsWith("ko") ? "ko" : "en";
}

/** First of the browser's languages that the site offers, if any. */
export function browserLang(): SiteLang | null {
	const languages = navigator.languages?.length ? navigator.languages : [navigator.language];
	for (const language of languages) {
		const code = language.toLowerCase();
		if (code.startsWith("ko")) return "ko";
		if (code.startsWith("en")) return "en";
	}
	return null;
}

export function storedLang(): SiteLang | null {
	try {
		const value = localStorage.getItem(LANGUAGE_STORAGE_KEY);
		return value === "en" || value === "ko" ? value : null;
	} catch {
		return null;
	}
}

export function rememberLang(lang: SiteLang): void {
	try {
		localStorage.setItem(LANGUAGE_STORAGE_KEY, lang);
	} catch {
		// Private browsing can refuse storage; the choice then lasts one page.
	}
}

/** The same page in the other language. */
export function counterpartPath(path: string, from: SiteLang): string {
	if (from === "ko") return path.replace(/^\/ko(\/|$)/, "/");
	return `/ko${path.startsWith("/") ? path : `/${path}`}`;
}

/** Remembers the language of any link marked with data-lang-switch="<lang>". */
export function rememberLanguageLinks(root: ParentNode = document): void {
	for (const link of root.querySelectorAll<HTMLElement>("[data-lang-switch]")) {
		link.addEventListener("click", () => {
			const lang = link.dataset.langSwitch;
			if (lang === "en" || lang === "ko") rememberLang(lang);
		});
	}
}
